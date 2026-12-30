// One read per poll. Ignore the creator's own words and hidden dialogs.
// In particular "重新上传", "删除" and a bare <video> are not receipts.
function readUpload(id) {
  const root = id === 'channels' ? document.querySelector('wujie-app')?.shadowRoot || document : document;
  const visible = e => e?.getClientRects().length && getComputedStyle(e).visibility !== 'hidden';
  const has = selector => [...root.querySelectorAll(selector)].some(visible);
  let text = root === document ? document.body?.innerText || '' :
    [...root.children].filter(visible).map(e => e.innerText || '').join('\n');
  for (const el of root.querySelectorAll('[contenteditable=true],.ql-editor,textarea,.input-editor')) {
    if (el.innerText?.trim()) text = text.replace(el.innerText, '');
  }
  const failure = text.match(/视频上传失败|上传失败|上传出错|无视频流信息|文件已损坏|视频格式不支持|不支持的视频格式|文件大小超出限制|无法上传视频|Upload failed|Media upload error/i);
  if (failure) return { error: failure[0], done: false };
  // Some uploaders display the number on its own line. Limit the fallback
  // to a visible progress widget inside the uploader while it is busy.
  const meter = id === 'channels' ? '.media-progress .ant-progress-text' :
    id === 'douyin' ? '[class*="upload-progress-inner-"] span' : null;
  const reading = meter && /取消上传|上传过程中|上传中/.test(text)
    ? [...root.querySelectorAll(meter)].filter(visible).map(el => el.innerText.trim())
      .find(s => /^(?:100|[0-9]{1,2})(?:\.[0-9]+)?\s*%$/.test(s)) : '';
  const percent = reading?.match(/([0-9.]+)\s*%/) || text.match(/(?:上传(?:进度|中)?|Uploading)[^\n%]{0,16}?(\d{1,3}(?:\.\d+)?)\s*%/i);
  // The progress number becomes a check mark before the server has
  // finished processing the video. Keep waiting for a real receipt.
  const processing = id === 'channels' && /取消上传/.test(text) &&
    has('.media-progress .ant-progress-status-success');
  const progress = percent ? Number(percent[1]) + '%' : processing ? '100%' : '';
  const busy = /上传过程中|正在上传|上传中|取消上传|Uploading\b/i.test(text) || (percent && Number(percent[1]) < 100);
  if (busy) return { done: false, progress };
  // Instructions such as "请等待视频上传完成后再发布" can remain visible
  // for the whole session. Neither an instruction nor a generic policy
  // check is evidence that the current upload reached the server.
  const confirmed = text.split(/[\r\n]+/).some(line =>
    !/(?:等待|请等|尚未|未|待|如果|若|直到|当|请在|需要|须|没有|还没|未能)\s*(?:该|此)?(?:视频|文件)?\s*上传|上传(?:完成|成功|完毕)(?:之后|后|前|才|时)|not (?:yet )?uploaded|until .*upload/i.test(line) &&
    /(?:视频|文件)?上传(?:成功|完成|完毕)|视频已上传|视频转码中|转码完成|Upload complete\b/i.test(line));
  const processed = has('[data-upload-status="success"],[data-upload-state="done"]') ||
    [...root.querySelectorAll('video')].some(v => visible(v) && /^https?:/.test(v.currentSrc || v.src) &&
      v.readyState >= 1 && v.duration > 0 && Number.isFinite(v.duration));
  if (id === 'xhs') {
    const cover = has('.cover .default,.cover-edit-entry-text,.cover-edit-stack');
    if (confirmed || (processed && cover)) return { done: true };
    // This editor keeps a blob player after the last chunk. The upload
    // row is replaced by a named file AND its HD inspection result.
    // Ignore unrelated suggestions, the caption and the retry button alone.
    const accepted = [...root.querySelectorAll('.publish-page-content-media-content')].some(box => {
      const name = box.querySelector('.cover-container .preview-new .name');
      const stage = box.querySelector('.cover-container .preview-new .stage');
      const action = box.querySelector('.video-plugin-title-action');
      return visible(box) && visible(name) && /\.(mp4|mov|m4v|flv|avi|mkv|webm)$/i.test(name.innerText.trim()) &&
        visible(stage) && /^检测为高清视频(?:。|$)/.test(stage.innerText.trim()) &&
        visible(action) && action.innerText.trim() === '重新上传';
    });
    const player = [...root.querySelectorAll('video')].some(v => visible(v) &&
      v.readyState >= 1 && Number.isFinite(v.duration) && v.duration > 0 && v.videoWidth > 0);
    return { done: !!(cover && player && accepted && !has('.cover-container .uploading')) };
  }
  if (id === 'douyin') return { done: confirmed || (processed && /选择封面|设置封面|编辑封面/.test(text)) };
  if (id === 'channels') {
    if (confirmed || (processed && has('.vertical-cover-wrap .edit-btn,.horizon-cover-wrap .edit-btn'))) return { done: true };
    // Channels can remove every completion message. The visible player
    // uses a local blob even after upload. Require the corresponding HTTPS
    // capture stream, both populated cover slots and an enabled form.
    const loaded = v => v && v.readyState >= 1 && v.videoWidth > 0 && Number.isFinite(v.duration) && v.duration > 0;
    const player = [...root.querySelectorAll('.video-content video')].find(v => visible(v) && loaded(v));
    const capture = player && [...root.querySelectorAll('.cover-control-wrap .capture-video-container video')].some(v =>
      loaded(v) && /^https:/.test(v.currentSrc || v.src) && Math.abs(v.duration - player.duration) < .5);
    const slots = ['.vertical-cover-wrap', '.horizon-cover-wrap'].every(selector =>
      [...root.querySelectorAll(selector)].some(slot => visible(slot) && slot.querySelector('.edit-btn') &&
        [...slot.querySelectorAll('img')].some(i => /^https:/.test(i.currentSrc || i.src) && i.complete &&
          i.naturalWidth > 50 && !/placeholder|default.cover|empty/i.test(i.src))));
    const enabled = [...root.querySelectorAll('button,[role=button]')].some(e =>
      visible(e) && !e.disabled && e.getAttribute('aria-disabled') !== 'true' && !/disabled/.test(e.className) &&
      /^(发表|发布|定时发表|保存草稿|保存为草稿)$/.test(e.innerText.trim()));
    return { done: !!(capture && slots && enabled) };
  }
  if (id === 'x') {
    const media = has('[data-testid=attachments] video,[data-testid=attachments] img,[data-testid=videoComponent],[aria-label*="Remove media"],[aria-label*="移除媒体"]');
    return { done: media && !has('[data-testid=attachments] [role=progressbar]') };
  }
  if (id === 'youtube') {
    const t = root.querySelector('ytcp-video-upload-progress,ytcp-multi-progress-monitor')?.innerText || '';
    return { done: confirmed || (!/尚未|未完成|还没有|not yet/i.test(t) && /已上传|正在处理|Processing|检查完毕|Checks complete|Checks found no issues|未发现任何问题/i.test(t)) };
  }
  return { done: confirmed };
}

export const uploadProbe = id => `(${readUpload.toString()})(${JSON.stringify(id)})`;
export const uploadDone = id => `(${uploadProbe(id)}).done`;
