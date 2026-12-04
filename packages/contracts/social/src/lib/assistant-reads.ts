import { defineAssistantReads } from '@enterprise-platform/contracts-assistant';
import { SOCIAL_ROUTES } from './contracts-social-routes.js';

const POST_COLUMNS = {
  publishedAt: { label: 'Đăng lúc', type: 'datetime' },
  title: 'Tiêu đề',
  bodyHtml: 'Nội dung',
  'author.name': 'Người đăng',
  'group.name': 'Nhóm',
} as const;

/** Nguồn số liệu Trợ lý đọc được ở Mạng nội bộ. API chỉ trả bài người hỏi xem được. */
export const SOCIAL_ASSISTANT_READS = defineAssistantReads('social', {
  announcements: {
    key: 'social.announcement',
    title: 'Thông báo mới',
    describe: 'Các thông báo mới nhất của công ty và của nhóm người hỏi tham gia.',
    permission: 'module.access',
    path: '/api/social/v1/feed?scope=all&kind=announcement&limit=50',
    rows: 'items',
    page: SOCIAL_ROUTES.wall({ announcementsOnly: true }),
    columns: POST_COLUMNS,
  },
  posts: {
    key: 'social.post',
    title: 'Bài đăng theo từ khoá',
    describe: 'Công ty hoặc đồng nghiệp đã thông báo, đăng gì về một chủ đề.',
    permission: 'module.access',
    path: '/api/social/v1/search/posts?limit=50',
    rows: 'items',
    page: SOCIAL_ROUTES.search(),
    params: {
      q: { describe: 'Một hoặc hai từ chính của chủ đề (bài phải có đủ các từ này)', type: 'text', required: true },
      from: { describe: 'Từ ngày', type: 'date' },
      to: { describe: 'Đến ngày', type: 'date' },
    },
    columns: POST_COLUMNS,
  },
});
