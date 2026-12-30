// Portable WeChat types and the single safe renderer used by both the
// workbench preview and the official upload. Input is text, never HTML.
export type Picture = { after: number; at: number; caption: string; key: string };
export type WechatArticle = {
  format:'illustrated-v1'; title:string; digest:string; body:string; coverTitle:string;
  sourceKey:string; duration:number; coverAt?:number; figures:Picture[]; aiGenerated:boolean;
  master:'wxmaster'; covers:string[]; coverKeys:Record<string,string>;
};
export const isIllustrated = (v:any):v is WechatArticle => v?.format==='illustrated-v1';
export const cp=(s:string,n:number)=>Array.from(s).slice(0,n).join('');
export const escapeArticle=(s:string)=>s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function text(raw:any,name:string,limit:number) {
  const s=typeof raw==='string'?raw.replace(/\r\n?/g,'\n').trim():'';
  if(!s||Array.from(s).length>limit||/[\u0000-\u0009\u000b-\u001f\u007f\u202a-\u202e]|<\s*\/?\s*[a-z!][^>]*>|!\[|\]\(|(?:javascript|file|data|https?):(?:\/|image|text)|```/i.test(s))
    throw Error(name+'缺失、过长或包含外部内容，请提供纯文字。');
  if(name!=='公众号正文'&&s.includes('\n'))throw Error(name+'请使用单行文字。');
  return s;
}
export const articleLines=(s:string)=>s.split(/\n+/).map(line=>line.trim()).filter(Boolean);
export const plainArticle=(s:string)=>s.replace(/^#{1,3}\s+/gm,'').replace(/\*\*/g,'');
export function normalizeArticle(input:any,duration:number,sourceKey:string,ai:boolean):WechatArticle {
  if(!Number.isFinite(duration)||duration<=0||!/^[0-9a-f]{64}$/.test(sourceKey))throw Error('未确认公众号图文的来源视频。');
  const title=text(input?.title,'公众号标题',32);
  const body=text(input?.body,'公众号正文',12000);
  const blocks=articleLines(body);
  const paragraphs=blocks.filter(v=>!/^#{1,3}\s+/.test(v));
  if(paragraphs.length<3||plainArticle(paragraphs.join('')).length<120)
    throw Error('请按视频内容写出完整文章，不能直接用视频简介发表。');
  if(blocks.length>95 || blocks.some(v=>v.startsWith('#')&&!/^#{1,3}\s+\S/.test(v)||v.split('**').length%2===0))
    throw Error('公众号正文的章节、加粗符号或段落数量有误。');
  const digest=text(input.digest||cp(plainArticle(paragraphs[0]),104),'公众号摘要',120);
  const coverTitle=text(input.coverTitle||title,'封面标题',32);
  const defaultCount=Math.min(paragraphs.length, duration<6?1:duration<40?2:3);
  const desired=input.figures??Array.from({length:defaultCount},(_,i)=>({
    at:Math.min(duration*.94,+(duration*(i+.5)/defaultCount).toFixed(2)),
    after:Math.max(1,Math.ceil(paragraphs.length*(i+1)/(defaultCount+1))),
  }));
  if(!Array.isArray(desired)||desired.length<1||desired.length>8)throw Error('公众号需 1 到 8 张视频配图。');
  const used=new Set<number>(),times=new Set<number>();
  const figures=desired.map((item:any,i:number)=>{
    const {after,at}=item||{};
    if(!Number.isInteger(after)||after<1||after>paragraphs.length||!Number.isFinite(at)||at<0||at>=duration||
        used.has(after)||times.has(at))throw Error('配图时间或段落超出范围，或位置重复。');
    used.add(after);times.add(at);
    const sec=Math.floor(at);
    const label=String(Math.floor(sec/60)).padStart(2,'0')+'分'+String(sec%60).padStart(2,'0')+'秒';
    return {after,at,key:'wxframe'+(i+1),caption:text(item.caption||'视频截图 · '+label,'配图说明',85)};
  });
  if(input?.coverAt!=null&&(!Number.isFinite(input.coverAt)||input.coverAt<0||input.coverAt>=duration))throw Error('公众号封面时间超出范围。');
  return {format:'illustrated-v1',title,digest,body,coverTitle,sourceKey,duration,...(input?.coverAt==null?{}:{coverAt:input.coverAt}),figures,aiGenerated:ai===true,
    master:'wxmaster',covers:['235x100','1x1'],coverKeys:{'235x100':'wxwide','1x1':'wxsquare'}};
}
export function validateArticle(v:any):WechatArticle {
  if(!isIllustrated(v))throw Error('请先根据成片准备公众号长文与配图。');
  const a=normalizeArticle(v,v.duration,v.sourceKey,v.aiGenerated);
  if(a.master!==v.master||a.figures.some((p,i)=>p.key!==v.figures[i].key)||a.covers.some(k=>a.coverKeys[k]!==v.coverKeys?.[k]))
    throw Error('公众号配图或封面与原稿不匹配。');
  return a;
}
const leaf=(s:string)=>'<span leaf="">'+escapeArticle(s)+'</span>';
const emphasis=(s:string)=>s.split('**').map((v,i)=>!v?'':i%2?
  '<span style="border-bottom:2px solid #52525b;font-weight:600;color:#27272a;">'+leaf(v)+'</span>':leaf(v)).join('');
export const articleDisclosure=(ai:boolean)=>ai?'本文使用 AI 辅助整理，视频含 AI 生成内容':'本文根据视频内容整理，使用 AI 辅助写作';
export const mediaURL=(s:string)=>{
  try{
    const u=new URL(s);
    return ['https:','http:'].includes(u.protocol)&&!u.username&&!u.password&&!u.port&&!u.hash&&
      !Array.from(u.searchParams.keys()).some(k=>/^(?:access_token|key|token|pass_ticket|uin|authkey|ticket)$/i.test(k))&&
      /^(?:(?:mmbiz|mmbiz\d+)\.qpic\.cn|mmbiz\.qlogo\.cn|mmbiz\.weixin\.qq\.com)$/.test(u.hostname)&&u.pathname.length>4;
  }catch{return false;}
};
// Inline typography, no remote style, script, iframe, author HTML, tracking,
// arbitrary Markdown image, or file URL. Each caption belongs to one frame.
export function renderArticle(input:WechatArticle,images:Record<string,string>,local=false) {
  const a=validateArticle(input);
  const out=[`<section style="max-width:677px;margin:0 auto;background:#ffffff;font-family:-apple-system,BlinkMacSystemFont,'PingFang SC','Microsoft YaHei',sans-serif;color:#52525b;line-height:1.8;letter-spacing:0.3px;overflow-x:hidden;">`];
  let section=0,n=0;
  for(const s of articleLines(a.body)){
    if(/^#{1,3}\s+/.test(s)){
      out.push(`<section style="margin:34px 10px 22px;padding-bottom:14px;border-bottom:1px solid #e4e4e7;"><p style="font-size:34px;font-weight:900;color:#a1a1aa;line-height:1.1;margin:0 0 8px;">${leaf(String(++section).padStart(2,'0'))}</p><h3 style="font-size:20px;font-weight:800;color:#27272a;margin:0;line-height:1.45;">${leaf(plainArticle(s))}</h3></section>`);
      continue;
    }
    n++;
    out.push(`<p style="margin:0 10px 21px;font-size:15px;line-height:1.8;text-align:justify;color:#52525b;letter-spacing:0.3px;">${emphasis(s)}</p>`);
    const image=a.figures.find(v=>v.after===n);
    if(!image)continue;
    const src=images[image.key];
    if(!(local?/^data:image\/(?:png|jpeg);base64,[a-zA-Z0-9+/]+=*$/.test(src):mediaURL(src)))throw Error('未能确认每一张正文配图。');
    out.push(`<section style="margin:24px 0 9px;padding:5px;border:1px solid #e4e4e7;border-radius:10px;background:#fff;"><section style="margin:0;border-radius:7px;overflow:hidden;"><span leaf=""><img src="${escapeArticle(src)}" style="max-width:100%;height:auto;display:block;margin:0 auto;"></span></section></section><p style="font-size:12px;text-align:center;color:#71717a;margin:0 10px 26px;">${leaf(image.caption)}</p>`);
  }
  out.push(`<p style="margin:32px 10px 12px;padding-top:16px;border-top:1px solid #e4e4e7;font-size:12px;color:#71717a;line-height:1.7;">${leaf(articleDisclosure(a.aiGenerated))}</p></section>`);
  const html=out.join('');
  if(!local&&(Array.from(html).length>=20000||new TextEncoder().encode(html).length>=1000000))throw Error('图文排版超过公众号接口上限，请精简段落，不会截断发出。');
  return html;
}
