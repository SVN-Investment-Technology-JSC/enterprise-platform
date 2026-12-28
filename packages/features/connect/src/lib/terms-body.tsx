'use client';

import s from './customer-account.module.css';

/**
 * Nội dung thoả thuận (văn bản Super admin nhập): các khối cách nhau dòng trống, dòng đầu của khối ngắn ("1. Phạm vi") là tiêu đề, dòng "- " là gạch đầu dòng.
 * Văn bản thường, không diễn giải HTML.
 */
export function TermsBody({ body }: { body: string }) {
  const blocks = body.replace(/\r\n?/g, '\n').split(/\n{2,}/).map((block) => block.split('\n').filter((line) => line.trim())).filter((lines) => lines.length > 0);
  return (
    <div className={s.terms}>
      {blocks.map((lines, index) => {
        const [first, ...rest] = lines;
        const heading = rest.length > 0 && first.length <= 80 && !first.startsWith('- ');
        const body = heading ? rest : lines;
        const bullets = body.filter((line) => line.startsWith('- '));
        return (
          <section key={index} style={{ marginBottom: 10 }}>
            {heading ? <h3 style={{ fontSize: 14, margin: '0 0 4px' }}>{first.replace(/^#+\s*/, '')}</h3> : null}
            {body.map((line, i) =>
              line.startsWith('- ') ? null : <p key={`p${i}`} style={{ margin: '0 0 4px' }}>{line.replace(/^#+\s*/, '')}</p>,
            )}
            {bullets.length > 0 ? <ul style={{ margin: 0, paddingLeft: 18 }}>{bullets.map((line, i) => <li key={`b${i}`}>{line.slice(2)}</li>)}</ul> : null}
          </section>
        );
      })}
    </div>
  );
}
