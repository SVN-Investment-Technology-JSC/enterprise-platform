import { assistantReadProblems } from '@enterprise-platform/contracts-assistant';
import { SOCIAL_ASSISTANT_READS } from './assistant-reads.js';
import type { SocialPost } from './contracts-social.js';

describe('SOCIAL_ASSISTANT_READS', () => {
  it('khai báo hợp lệ theo chuẩn của Trợ lý', () => {
    expect(assistantReadProblems(SOCIAL_ASSISTANT_READS)).toEqual([]);
  });

  it('cột là trường có thật của bài đăng', () => {
    type Column = keyof SocialPost | `author.${keyof SocialPost['author']}` | `group.${keyof NonNullable<SocialPost['group']>}`;
    const { columns } = SOCIAL_ASSISTANT_READS.posts;
    const paths: readonly Column[] = Object.keys(columns) as (keyof typeof columns)[];
    expect(paths).toContain('bodyHtml');
  });
});
