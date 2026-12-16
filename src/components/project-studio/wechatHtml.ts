import type { ContentProject, PlatformVariant, VariantCover } from '../../types';

function escapeHtml(str: string): string {
  return (str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const imgBlock = (url: string, caption: string, radius = 8, margin = 16) =>
  `<div style="margin:${margin}px 0;text-align:center;"><img src="${escapeHtml(url)}" style="max-width:100%;border-radius:${radius}px;box-shadow:0 2px 10px rgba(0,0,0,0.07);" /><p style="font-size:12px;color:#888;margin-top:4px;">${escapeHtml(caption)}</p></div>`;

export function generateWeChatHtml(title: string, markdownText: string, covers: VariantCover[]): string {
  let html = `<section style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;color:#222;line-height:1.8;letter-spacing:0.5px;padding:10px 0;">`;
  if (title) html += `<h1 style="font-size:20px;font-weight:bold;color:#07c160;margin-bottom:16px;border-bottom:2px solid #07c160;padding-bottom:8px;">${escapeHtml(title)}</h1>`;

  const headerCover = covers.find(c => c.usage === 'primary' || c.usage === 'channels_vertical') || covers[0];
  const bodyImages = covers.filter(c => c !== headerCover);
  if (headerCover?.url) html += imgBlock(headerCover.url, `[封面图 - ${headerCover.ratio || '标准'}]`);

  let bodyImgIdx = 0;
  let inList = false;
  const closeList = () => { if (inList) { html += '</ul>'; inList = false; } };

  for (const rawLine of markdownText.split('\n')) {
    const line = rawLine.trim();
    if (!line) { closeList(); continue; }

    const marker = line.match(/^\[(?:插图|图)(\d+)\]$/);
    if (marker) {
      closeList();
      const idx = parseInt(marker[1], 10) - 1;
      const target = bodyImages[idx] || covers[idx];
      if (target?.url) html += imgBlock(target.url, `[图${idx + 1}: ${target.name || '正文配图'}]`, 8, 18);
      continue;
    }

    if (line.startsWith('- ') || line.startsWith('* ')) {
      if (!inList) { html += `<ul style="margin:10px 0;padding-left:20px;color:#333;">`; inList = true; }
      html += `<li style="margin-bottom:6px;">${escapeHtml(line.slice(2))}</li>`;
      continue;
    }

    closeList();
    if (line.startsWith('### ')) {
      html += `<h3 style="font-size:16px;font-weight:bold;color:#111;margin:18px 0 8px 0;display:flex;align-items:center;"><span style="display:inline-block;width:4px;height:16px;background:#07c160;margin-right:8px;border-radius:2px;"></span>${escapeHtml(line.slice(4))}</h3>`;
      if (bodyImgIdx < bodyImages.length && !markdownText.includes('[插图')) {
        const cur = bodyImages[bodyImgIdx++];
        if (cur?.url) html += imgBlock(cur.url, `[插图${bodyImgIdx}: ${cur.name || ''}]`, 6, 14);
      }
    } else if (line.startsWith('## ')) {
      html += `<h2 style="font-size:17px;font-weight:bold;color:#07c160;margin:24px 0 10px 0;border-left:4px solid #07c160;padding-left:10px;">${escapeHtml(line.slice(3))}</h2>`;
    } else if (line.startsWith('# ')) {
      html += `<h1 style="font-size:19px;font-weight:bold;color:#07c160;margin:24px 0 12px 0;">${escapeHtml(line.slice(2))}</h1>`;
    } else if (line.startsWith('> ')) {
      html += `<blockquote style="margin:14px 0;padding:10px 14px;background:#f7f9fa;border-left:3px solid #07c160;color:#555;font-size:14px;border-radius:4px;">${escapeHtml(line.slice(2))}</blockquote>`;
    } else {
      html += `<p style="margin:12px 0;color:#333;">${escapeHtml(line)}</p>`;
    }
  }
  closeList();
  return `${html}</section>`;
}

export function downloadGzhPackage(project: ContentProject, variant: PlatformVariant) {
  const dateStr = new Date().toISOString().split('T')[0];
  const lines = [
    '---', `projectId: "${project.id}"`, `variantId: "${variant.id}"`, 'platform: "gzh"',
    `format: "${variant.format}"`, `title: "${variant.title}"`, `date: "${dateStr}"`,
    `revision: ${project.masterDraft?.currentRev || 1}`,
    `sourceIds: ${JSON.stringify(project.sources?.map(s => s.id).filter(Boolean) || [])}`,
    `sourceUrls: ${JSON.stringify(project.sources?.map(s => s.url).filter(Boolean) || [])}`,
    `publicationState: "${variant.status}"`, `coversCount: ${variant.covers?.length || 0}`, '---', '',
    `# ${variant.title}`, '', variant.content, '', '## 图片插图清单与排版映射点', '',
    ...(variant.covers || []).map((c, idx) =>
      `- [图${idx + 1}] 用途: ${c.usage} (${c.usage === 'primary' || idx === 0 ? '封面主图' : `正文插图 [插图${idx}]`}) | 比例: ${c.ratio} | 本地URL: ${c.url}`
    ),
  ];
  const url = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' }));
  Object.assign(document.createElement('a'), { href: url, download: `gzh-article-${project.id}-${dateStr}.md` }).click();
  URL.revokeObjectURL(url);
}
