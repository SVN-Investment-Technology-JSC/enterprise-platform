'use client';

import type { MailLinkEntity } from '@enterprise-platform/contracts-mail';
import { SearchableSelect, authFetch, toast } from '@enterprise-platform/shared-ui';
import { useEffect, useState } from 'react';
import { mailApi } from './mail-api';
import { Field, MailDialog, buttonClass, primaryClass } from './mail-dialog';

const TYPES: { value: MailLinkEntity; label: string; path: string }[] = [
  { value: 'customer', label: 'Khách hàng', path: '/api/crm/v1/customers' },
  { value: 'opportunity', label: 'Dự án bán hàng (cơ hội)', path: '/api/crm/v1/opportunities' },
  { value: 'quote', label: 'Báo giá', path: '/api/crm/v1/quotes' },
];

interface Option {
  readonly value: string;
  readonly label: string;
}

/** "Gắn vào…": gắn thư đang đọc vào khách hàng, cơ hội hoặc báo giá của CRM (chọn theo quyền xem của chính người dùng ở CRM). */
export function MailLinkDialog({ accountId, folder, uid, onClose }: { accountId: string; folder: string; uid: number; onClose: () => void }) {
  const [type, setType] = useState<MailLinkEntity>('customer');
  const [text, setText] = useState('');
  const [options, setOptions] = useState<Option[]>([]);
  const [entity, setEntity] = useState('');
  const [problem, setProblem] = useState('');
  const config = TYPES.find((item) => item.value === type)!;

  useEffect(() => {
    let cancelled = false;
    setProblem('');
    const handle = window.setTimeout(async () => {
      try {
        const response = await authFetch(`${config.path}?q=${encodeURIComponent(text)}&pageSize=10`, { credentials: 'same-origin', cache: 'no-store' });
        if (!response.ok) throw new Error(response.status === 403 ? 'Bạn chưa có quyền xem mục này ở CRM.' : 'Không tải được danh sách (CRM chưa bật cho công ty?).');
        const body = (await response.json()) as { items?: { id: string; name?: string; code?: string; customerName?: string }[] };
        if (cancelled) return;
        setOptions((body.items ?? []).map((item) => ({ value: item.id, label: type === 'quote' ? `${item.code ?? ''} · ${item.customerName ?? ''}` : (item.name ?? item.code ?? item.id) })));
      } catch (error) {
        if (!cancelled) {
          setOptions([]);
          setProblem(error instanceof Error ? error.message : 'Không tải được danh sách.');
        }
      }
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(handle);
    };
  }, [config.path, text, type]);

  const save = async () => {
    try {
      await mailApi.link({ accountId, folder, uid, entityType: type, entityId: entity });
      toast.success('Đã gắn thư vào hồ sơ.');
      onClose();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Không gắn được.');
    }
  };

  return (
    <MailDialog title="Gắn thư vào hồ sơ" onClose={onClose} width={460}>
      <div className="space-y-3">
        <Field label="Loại hồ sơ">
          <SearchableSelect
            options={TYPES.map((item) => ({ value: item.value, label: item.label }))}
            value={type}
            searchInDropdown
            hideDropdownSearch
            height={36}
            onChange={(value) => {
              setType(value as MailLinkEntity);
              setEntity('');
              setText('');
            }}
          />
        </Field>
        <Field label="Hồ sơ" hint="Gõ để tìm. Chỉ hiện hồ sơ bạn được xem ở CRM.">
          <SearchableSelect options={options} value={entity} searchInDropdown placeholder="Chọn hồ sơ" searchPlaceholder="Tìm..." onSearchChange={setText} onChange={setEntity} />
        </Field>
        {problem ? <p className="text-[12px] text-red-700">{problem}</p> : null}
        <p className="text-[12px] text-slate-500">Chỉ lưu tham chiếu thư (tiêu đề, người gửi, ngày) để mở lại từ hồ sơ; nội dung thư vẫn nằm ở máy chủ mail và chỉ bạn mở được.</p>
        <div className="flex justify-end gap-2">
          <button type="button" className={buttonClass} onClick={onClose}>
            Huỷ
          </button>
          <button type="button" className={primaryClass} disabled={!entity} onClick={() => void save()}>
            Gắn
          </button>
        </div>
      </div>
    </MailDialog>
  );
}
