//! Icon phân hệ của web (Brand Studio) cho thanh điều hướng trái: trang chat (cùng gốc ERP, có phiên) tải danh mục icon
//! `/api/platform/v1/brand/slots/manifest` rồi gửi sang app (`{type:'brand-icons', icons:{<vị trí>: {model, ...}}}`); app LỌC SẠCH ở đây
//! trước khi đưa cho trang nội bộ (trang có quyền gửi lệnh cho app, nên không nhận gì ngoài hình SVG thuần).
//!
//! Chỉ giữ các vị trí thanh dùng (`SLOTS`), chỉ các thẻ hình của mô hình icon (`TAGS`, giống `SvgNode` của web), thuộc tính tên
//! hợp lệ, không `on*`/`style`, liên kết chỉ trỏ nội bộ `#…`, `url(…)` chỉ `url(#…)`; giới hạn độ sâu, số nút và độ dài.

use serde_json::{Map, Value};

/// Vị trí icon của web mà thanh điều hướng dùng (khu nào không có vị trí tương ứng thì giữ icon sẵn có của app).
pub const SLOTS: [&str; 19] = [
    "header.notifications",
    "module.chat",
    "module.workspace",
    "module.procedure",
    "module.calendar",
    "module.hrm",
    "module.shared",
    "module.correspondence",
    "module.crm",
    "module.finance",
    "module.inventory",
    "module.maintenance",
    "module.report",
    "module.mail",
    "module.connect",
    "module.social",
    "module.assistant",
    "nav.settings",
    // Khu Họp của thanh (cùng vị trí với nút "Họp bằng link" ở màn Chat của mobile).
    "call.meeting.entry",
];

const TAGS: [&str; 11] = ["path", "rect", "ellipse", "circle", "g", "symbol", "defs", "linearGradient", "radialGradient", "stop", "mask"];
const MAX_DEPTH: usize = 8;
const MAX_NODES: usize = 600;
const MAX_ATTR_LEN: usize = 8000;
/// Trần kích thước tin `brand-icons` (các tin khác vẫn 8 KB).
pub const MAX_MESSAGE_BYTES: usize = 256 * 1024;

fn attr_name_ok(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    !name.is_empty()
        && name.len() <= 40
        && name.chars().next().is_some_and(|c| c.is_ascii_alphabetic())
        && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == ':')
        && !lower.starts_with("on")
        && lower != "style"
}

fn attr_value_ok(name: &str, value: &str) -> bool {
    let lower = value.to_ascii_lowercase();
    if value.len() > MAX_ATTR_LEN || value.chars().any(|c| c.is_control() && c != '\n' && c != '\t') {
        return false;
    }
    if lower.contains("javascript:") || lower.contains("data:") || lower.contains('<') || lower.contains("expression(") {
        return false;
    }
    let name = name.to_ascii_lowercase();
    if name == "href" || name.ends_with(":href") {
        return value.starts_with('#');
    }
    // `url(...)` chỉ được trỏ tới định nghĩa trong chính icon (dải màu, mặt nạ).
    let mut rest = lower.as_str();
    while let Some(at) = rest.find("url(") {
        let after = rest[at + 4..].trim_start_matches(['\'', '"', ' ']);
        if !after.starts_with('#') {
            return false;
        }
        rest = &rest[at + 4..];
    }
    true
}

fn clean_attrs(value: Option<&Value>) -> Option<Map<String, Value>> {
    let mut out = Map::new();
    let Some(object) = value else { return Some(out) };
    for (name, value) in object.as_object()? {
        let Some(text) = value.as_str() else { continue };
        if attr_name_ok(name) && attr_value_ok(name, text) {
            out.insert(name.clone(), Value::String(text.to_owned()));
        }
    }
    Some(out)
}

fn clean_nodes(value: Option<&Value>, depth: usize, budget: &mut usize) -> Option<Vec<Value>> {
    let Some(list) = value else { return Some(Vec::new()) };
    let mut out = Vec::new();
    for node in list.as_array()? {
        if depth >= MAX_DEPTH || *budget == 0 {
            return None;
        }
        *budget -= 1;
        let object = node.as_object()?;
        let tag = object.get("tag")?.as_str()?;
        if !TAGS.contains(&tag) {
            continue;
        }
        let mut cleaned = Map::new();
        cleaned.insert("tag".into(), Value::String(tag.to_owned()));
        cleaned.insert("attrs".into(), Value::Object(clean_attrs(object.get("attrs"))?));
        let children = clean_nodes(object.get("children"), depth + 1, budget)?;
        if !children.is_empty() {
            cleaned.insert("children".into(), Value::Array(children));
        }
        out.push(Value::Object(cleaned));
    }
    Some(out)
}

/// Một icon: `{model:{viewBox, rootAttrs, defs, children}}` → bản đã lọc `{key, viewBox, rootAttrs, defs, children}` (`key` đổi khi icon đổi,
/// để trang chỉ vẽ lại khi cần). `None` nếu hỏng.
fn clean_icon(value: &Value) -> Option<Value> {
    let object = value.as_object()?;
    let model = object.get("model")?.as_object()?;
    let view_box = model.get("viewBox")?.as_str()?;
    if view_box.len() > 64 || !view_box.chars().all(|c| c.is_ascii_digit() || matches!(c, ' ' | '.' | '-' | ',')) {
        return None;
    }
    let mut budget = MAX_NODES;
    let defs = clean_nodes(model.get("defs"), 0, &mut budget)?;
    let children = clean_nodes(model.get("children"), 0, &mut budget)?;
    if children.is_empty() {
        return None;
    }
    let key = format!(
        "{}:{}",
        object.get("iconId").and_then(Value::as_str).unwrap_or("").chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').take(64).collect::<String>(),
        object.get("version").and_then(Value::as_u64).unwrap_or(0)
    );
    let mut out = Map::new();
    out.insert("key".into(), Value::String(key));
    out.insert("viewBox".into(), Value::String(view_box.to_owned()));
    out.insert("rootAttrs".into(), Value::Object(clean_attrs(model.get("rootAttrs"))?));
    out.insert("defs".into(), Value::Array(defs));
    out.insert("children".into(), Value::Array(children));
    Some(Value::Object(out))
}

/// Các icon đã lọc, theo vị trí (chỉ vị trí trong `SLOTS`; icon hỏng bị bỏ, không làm hỏng các icon khác).
pub fn clean(icons: &Value) -> Option<Value> {
    let object = icons.as_object()?;
    let mut out = Map::new();
    for slot in SLOTS {
        if let Some(icon) = object.get(slot).and_then(clean_icon) {
            out.insert(slot.to_owned(), icon);
        }
    }
    Some(Value::Object(out))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn icon(children: Value) -> Value {
        json!({ "iconId": "icon-abc", "version": 3, "model": { "viewBox": "0 0 24 24", "rootAttrs": { "fill": "none", "stroke": "#c6e5f5" }, "defs": [], "children": children } })
    }

    #[test]
    fn giu_icon_hop_le_cua_vi_tri_thanh_dung() {
        let cleaned = clean(&json!({
            "module.hrm": icon(json!([{ "tag": "rect", "attrs": { "x": "0", "width": "24", "fill": "url(#g1)" } }])),
            "dashboard.quick.leave": icon(json!([{ "tag": "path", "attrs": { "d": "M0 0" } }])),
            "call.meeting.entry": icon(json!([{ "tag": "path", "attrs": { "d": "M2 2" } }]))
        }))
        .unwrap();
        assert!(cleaned.get("call.meeting.entry").is_some(), "khu Họp nhận icon web vị trí call.meeting.entry");
        let hrm = &cleaned["module.hrm"];
        assert_eq!(hrm["key"], "icon-abc:3");
        assert_eq!(hrm["viewBox"], "0 0 24 24");
        assert_eq!(hrm["rootAttrs"]["stroke"], "#c6e5f5");
        assert_eq!(hrm["children"][0]["attrs"]["fill"], "url(#g1)");
        assert!(cleaned.get("dashboard.quick.leave").is_none(), "vị trí thanh không dùng thì bỏ");
    }

    #[test]
    fn loai_the_va_thuoc_tinh_nguy_hiem() {
        let cleaned = clean(&json!({
            "module.crm": icon(json!([
                { "tag": "script", "attrs": { "x": "1" } },
                { "tag": "foreignObject", "attrs": {} },
                { "tag": "path", "attrs": { "d": "M0 0", "onclick": "alert(1)", "style": "x", "href": "https://evil", "fill": "url(https://evil/x)", "stroke": "javascript:alert(1)", "data-x": "<b>" } },
                { "tag": "g", "attrs": { "xlink:href": "#ok" }, "children": [{ "tag": "circle", "attrs": { "r": "2" } }] }
            ]))
        }))
        .unwrap();
        let children = cleaned["module.crm"]["children"].as_array().unwrap();
        assert_eq!(children.len(), 2, "script / foreignObject bị bỏ");
        assert_eq!(children[0]["attrs"], json!({ "d": "M0 0" }));
        assert_eq!(children[1]["attrs"]["xlink:href"], "#ok");
        assert_eq!(children[1]["children"][0]["tag"], "circle");
    }

    #[test]
    fn icon_hong_bi_bo_khong_anh_huong_icon_khac() {
        let cleaned = clean(&json!({
            "module.finance": { "model": { "viewBox": "0 0 24 24;alert(1)", "children": [{ "tag": "path", "attrs": {} }] } },
            "module.social": { "model": { "viewBox": "0 0 24 24", "children": [] } },
            "module.calendar": icon(json!([{ "tag": "path", "attrs": { "d": "M1 1" } }]))
        }))
        .unwrap();
        assert!(cleaned.get("module.finance").is_none() && cleaned.get("module.social").is_none());
        assert!(cleaned.get("module.calendar").is_some());
        assert!(clean(&json!("x")).is_none());
    }

    #[test]
    fn gioi_han_do_sau_va_so_nut() {
        let mut node = json!({ "tag": "path", "attrs": {} });
        for _ in 0..12 {
            node = json!({ "tag": "g", "attrs": {}, "children": [node] });
        }
        assert!(clean(&json!({ "module.hrm": icon(json!([node])) })).unwrap().get("module.hrm").is_none());
        let many: Vec<Value> = (0..700).map(|_| json!({ "tag": "path", "attrs": {} })).collect();
        assert!(clean(&json!({ "module.hrm": icon(Value::Array(many)) })).unwrap().get("module.hrm").is_none());
    }
}
