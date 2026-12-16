import type { GoogleDrivePickerSession } from '@enterprise-platform/contracts-shared';

/** Phần của Google Picker mà ta dùng (kiểu tối thiểu, để thay bản giả trong test). */
export interface PickerNamespace {
  readonly ViewId: { readonly DOCS: string; readonly FOLDERS: string; readonly RECENTLY_PICKED: string };
  readonly Feature: { readonly MULTISELECT_ENABLED: string };
  readonly Action: { readonly PICKED: string; readonly CANCEL: string };
  readonly Response: { readonly ACTION: string; readonly DOCUMENTS: string };
  readonly Document: { readonly ID: string; readonly NAME: string; readonly MIME_TYPE: string };
  DocsView: new (viewId?: string) => PickerView;
  PickerBuilder: new () => PickerBuilder;
}

export interface PickerView {
  setIncludeFolders(value: boolean): PickerView;
  setSelectFolderEnabled(value: boolean): PickerView;
  setOwnedByMe(value: boolean): PickerView;
  setMimeTypes(value: string): PickerView;
  setFileIds(value: string): PickerView;
  setLabel?(value: string): PickerView;
}

export interface PickerBuilder {
  setOAuthToken(token: string): PickerBuilder;
  setDeveloperKey(key: string): PickerBuilder;
  setAppId(id: string): PickerBuilder;
  setLocale(locale: string): PickerBuilder;
  setTitle(title: string): PickerBuilder;
  addView(view: PickerView | string): PickerBuilder;
  enableFeature(feature: string): PickerBuilder;
  setCallback(callback: (data: Record<string, unknown>) => void): PickerBuilder;
  build(): { setVisible(visible: boolean): void };
}

export interface PickedFile {
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
}

/**
 * - `files`: chọn nhiều tệp và thư mục (Của tôi, Được chia sẻ, Gần đây);
 * - `folder`: chọn một thư mục đích để xuất;
 * - `grant`: cho phép ERP mở đúng tệp `fileIds` (người xem lối tắt của người khác, quyền hẹp `drive.file`).
 */
export type PickerMode = 'files' | 'folder' | 'grant';

export function buildPicker(
  google: PickerNamespace,
  session: GoogleDrivePickerSession,
  mode: PickerMode,
  fileIds: readonly string[],
  onDone: (files: PickedFile[]) => void,
) {
  const builder = new google.PickerBuilder()
    .setOAuthToken(session.accessToken)
    .setDeveloperKey(session.apiKey)
    .setAppId(session.appId)
    .setLocale('vi');
  if (mode === 'folder') {
    builder
      .setTitle('Chọn thư mục trên Google Drive')
      .addView(new google.DocsView(google.ViewId.FOLDERS).setIncludeFolders(true).setSelectFolderEnabled(true).setMimeTypes('application/vnd.google-apps.folder'));
  } else if (mode === 'grant') {
    builder.setTitle('Cho phép ERP mở tệp này').addView(new google.DocsView(google.ViewId.DOCS).setIncludeFolders(true).setFileIds(fileIds.join(',')));
  } else {
    builder
      .setTitle('Chọn tệp hoặc thư mục từ Google Drive')
      .enableFeature(google.Feature.MULTISELECT_ENABLED)
      .addView(new google.DocsView(google.ViewId.DOCS).setIncludeFolders(true).setSelectFolderEnabled(true).setOwnedByMe(true))
      .addView(new google.DocsView(google.ViewId.DOCS).setIncludeFolders(true).setSelectFolderEnabled(true).setOwnedByMe(false))
      .addView(google.ViewId.RECENTLY_PICKED);
  }
  return builder
    .setCallback((data) => {
      const action = data[google.Response.ACTION];
      if (action === google.Action.PICKED) {
        const documents = (data[google.Response.DOCUMENTS] as Record<string, string>[] | undefined) ?? [];
        onDone(
          documents.map((doc) => ({ id: doc[google.Document.ID], name: doc[google.Document.NAME], mimeType: doc[google.Document.MIME_TYPE] })),
        );
      } else if (action === google.Action.CANCEL) {
        onDone([]);
      }
    })
    .build();
}

declare global {
  interface Window {
    gapi?: { load(name: string, options: { callback: () => void; onerror?: () => void }): void };
    google?: { picker?: PickerNamespace };
  }
}

let pickerLoading: Promise<PickerNamespace> | undefined;

/** Nạp thư viện Google Picker (một lần). Chỉ gọi khi người dùng bấm chọn tệp, không nạp lúc mở trang. */
export function loadPickerLibrary(): Promise<PickerNamespace> {
  if (window.google?.picker) return Promise.resolve(window.google.picker);
  pickerLoading ??= new Promise<PickerNamespace>((resolve, reject) => {
    const fail = () => {
      pickerLoading = undefined;
      reject(new Error('Không tải được Google Picker. Kiểm tra mạng rồi thử lại.'));
    };
    const script = document.createElement('script');
    script.src = 'https://apis.google.com/js/api.js';
    script.async = true;
    script.onerror = fail;
    script.onload = () => {
      if (!window.gapi) return fail();
      window.gapi.load('picker', {
        callback: () => (window.google?.picker ? resolve(window.google.picker) : fail()),
        onerror: fail,
      });
    };
    document.head.appendChild(script);
  });
  return pickerLoading;
}

/** Mở Picker, trả các tệp đã chọn (rỗng khi người dùng đóng hộp). */
export async function pickFromGoogle(
  session: GoogleDrivePickerSession,
  mode: PickerMode,
  fileIds: readonly string[] = [],
): Promise<PickedFile[]> {
  const google = await loadPickerLibrary();
  return new Promise<PickedFile[]>((resolve) => {
    buildPicker(google, session, mode, fileIds, resolve).setVisible(true);
  });
}
