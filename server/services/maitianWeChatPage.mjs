// Evaluated in the dedicated official tab only. Never consult cookies,
// hidden account APIs, JS stores or session parameters. Only explicit
// visible controls are allowed. "unknown" is deliberately not permission.
export function wechatAction(step, proof, expectedOwner) {
  const safe=location.origin==='https://mp.weixin.qq.com';
  if(!safe||window!==window.top)return {kind:'blocked'};
  const compact=s=>(s||'').normalize('NFC').replace(/[\s\u200b\ufeff]/g,'');
  const txt=n=>compact(n&&(n.value!==undefined&&n.matches('input,textarea')?n.value:n.innerText));
  const visible=n=>n&&n.getClientRects().length&&getComputedStyle(n).visibility==='visible'&&
    !n.closest('[inert],[hidden],[aria-hidden="true"]')&&getComputedStyle(n).opacity!=='0';
  const all=(root,sel)=>root?[...root.querySelectorAll(sel)].filter(visible):[];
  const single=items=>items.length===1?items[0]:undefined;
  const clean=(root,sel)=>all(root,sel).filter(e=>!e.closest('[contenteditable=true],.ProseMirror,#js_content'));
  const ctl='button,[role=button],a,.weui-desktop-btn,[role=menuitem],.weui-desktop-menu__name';
  const enabled=e=>visible(e)&&!e.disabled&&!e.closest('[disabled],[aria-disabled=true],.weui-desktop-btn_disabled,.disabled,.is-disabled');
  function button(root,pattern) {
    const matches=clean(root,ctl).filter(n=>enabled(n)&&pattern.test(txt(n)));
    return single(matches.filter(n=>!matches.some(other=>other!==n&&other.contains(n))));
  }
  const click=(e,next)=>{
    if(!enabled(e))return {kind:'blocked'};
    const link=e.closest('a[href]');
    if(link&&link.origin!==location.origin&&!/^(?:javascript:;?|javascript:void\(0\);?)$/i.test(link.getAttribute('href')))return {kind:'blocked'};
    if(!e.matches('.weui-desktop-icon-btn'))e.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});
    const r=e.getBoundingClientRect(),target=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
    if(!target||!e.contains(target))return {kind:'blocked'};
    e.click();
    return {kind:next};
  };
  const matchBody=(container,editing=false,rendered=false)=>{
    if(!container||container.querySelector('iframe,video,audio,object,embed,a[href]')||compact(container.textContent)!==proof.text)return false;
    const imgs=[...container.querySelectorAll('img')].filter(im=>!(editing&&im.className==='ProseMirror-separator'&&
      !['src','data-src','srcset','data-original','onerror','onload'].some(k=>im.hasAttribute(k))));
    return imgs.length===proof.images.length&&imgs.every((im,i)=>{
      try{
        const u=new URL(im.getAttribute('data-src')||im.src,location.href);
        return /^https?:$/.test(u.protocol)&&!u.username&&!u.password&&!u.port&&
          /^(?:mmbiz\d*\.qpic\.cn|mmbiz\.qlogo\.cn|mmbiz\.weixin\.qq\.com)$/.test(u.hostname)&&
          (rendered?u.origin==='https://mmbiz.qpic.cn'&&/^\/(?:sz_)?mmbiz_jpg\/[A-Za-z0-9_-]{8,200}\/(?:0|640)$/.test(u.pathname):
           u.pathname===proof.images[i]||proof.imagePaths?.[i]?.includes(u.pathname)===true);
      }catch{return false;}
    });
  };
  if(step==='live'){
    if(!/^\/s(?:\/|$)/.test(location.pathname))return {kind:'blocked'};
    const h=single(all(document,'#activity-name,h1.rich_media_title'));
    const body=single(all(document,'#js_content'));
    const owner=single(all(document,'#js_name,.rich_media_meta_nickname a'));
    const ok=txt(h)===compact(proof.title)&&
      (!expectedOwner||txt(owner)===compact(expectedOwner))&&!all(document,'#js_verify,.weui-msg__title,.verify_area').length;
    if(ok&&matchBody(body))return {kind:'live'};
    return {kind:ok&&matchBody(body,false,true)?'compare-figures':'unverified'};
  }
  if(location.pathname!=='/'&&!location.pathname.startsWith('/cgi-bin/'))return {kind:'blocked'};
  const dialogList=all(document,'[role=dialog],.weui-desktop-dialog,.weui-desktop-dialog__wrp,.dialog,.weui-desktop-popover');
  const dialogs=dialogList.filter(n=>!dialogList.some(m=>n!==m&&n.contains(m)));
  if(dialogs.length>1)return {kind:'ambiguous'};
  const modal=dialogs[0],label=txt(modal);
  if(all(document,'.login__type__container__scan,.login__type__container,.login__qrcode,.login_panel,.login__box,input[type=password]').length||
     clean(document,'.weui-desktop-global__info,[class*=login] h4').some(e=>/^(登录|扫码登录|账号登录)$/.test(txt(e))))
    return {kind:'login'};
  if(/微信验证|扫码|扫一扫|验证身份|验证码|管理员确认|微信确认|安全验证|安全保护|手机确认/.test(label)||
     all(document,'.weui-desktop-dialog [class*=qrcode],.js_qrcode,.verify_qrcode,.qrcode_panel').length)return {kind:'confirm'};
  if(expectedOwner){
    const owners=clean(document,'.weui-desktop-account__nickname,.weui-desktop-account__name,.account_nickname,.account_meta .nickname,.weui-desktop-name');
    if(!owners.length||owners.some(n=>txt(n)!==compact(expectedOwner)))return {kind:'wrong-owner'};
  }
  const title=compact(proof.title);
  const exact=(root,sel)=>all(root,sel).filter(e=>txt(e)===title);
  const rootTitle=single(all(document,'.title-editor__input .ProseMirror,#title-editor .ProseMirror,.ProseMirror[data-placeholder*="输入标题"],.title-editor__input[contenteditable=true],#title,input[name=title]'));
  const modern=location.pathname==='/cgi-bin/appmsg';
  const rootBody=single(all(document,modern?'.view.rich_media_content .ProseMirror':'#ueditor_0 .ProseMirror,.appmsg_edit_area .ProseMirror,.ProseMirror[contenteditable=true],#edui1_iframeholder [contenteditable=true]')
    .filter(e=>e!==rootTitle&&!e.closest('.title-editor__input,#title-editor,.digest-editor,.author-editor')));
  function sameDraft(){
    if(txt(rootTitle)!==title||!matchBody(rootBody,true))return false;
    const digests=all(document,'textarea[name=digest],#js_description,#digest,.digest-editor .ProseMirror,.appmsg_edit_digest textarea')
      .filter(e=>e.matches('textarea,input,[contenteditable=true]'));
    if(modern){
      const description=single([...document.querySelectorAll('textarea#js_description,input#js_description')]);
      if(!description||txt(description)!==compact(proof.digest))return false;
    }
    if(digests.some(e=>txt(e)!==compact(proof.digest)))return false;
    const extra=clean(document,'.appmsg_item,.weui-desktop-appmsg__item,.appmsg_preview_item,.appmsg_preview .js_appmsg_item');
    if(extra.length>1 || clean(document,'.js_dirty,.save-failed,[data-unsaved=true]').length)return false;
    return !clean(document,'.appmsg_edit_area label,.appmsg_edit_area [role=switch],.weui-desktop-form label').some(e=>
      /原创声明|声明原创|定时发表|付费阅读/.test(txt(e))&&(e.getAttribute('aria-checked')==='true'||e.querySelector('input:checked')));
  }
  // Only the exact second dialog after a checked, locked non-notifying
  // first click. Never reuse the original submit control in this state.
  const nonBroadcast=modern&&label==='发表未开启群发通知内容将展示在公众号主页，若允许平台推荐，内容有可能被推荐至看一看或其他推荐场景。查看详情继续发表取消';
  if(step==='continue'){
    if(!nonBroadcast||!sameDraft()||!declared()||modal.querySelector('input,[role=switch],select'))return {kind:'unsafe'};
    const next=button(modal,/^继续发表$/);
    return next?.matches('button.weui-desktop-btn_primary')?click(next,'continued'):{kind:'unsafe'};
  }
  if(step==='status'){
    if(nonBroadcast)return {kind:'continue'};
    if(/继续发表|开启群发通知|确认群发/.test(label))return {kind:'unsafe'};
    if(/发表失败|审核失败|审核不通过/.test(label))return {kind:'rejected'};
    if(/已提交审核|审核中/.test(label))return {kind:'review'};
    if(/发表成功|已发表|发布成功/.test(label)||clean(document,'.weui-desktop-toast,.weui-desktop-tips,.weui-desktop-msg__title,.success,[role=status]').some(e=>/发表成功|发布成功/.test(txt(e))))return {kind:'submitted'};
    return {kind:'unknown'};
  }
  if(step==='records'){
    if(modal)return {kind:'blocked'};
    const items=clean(document,'.publish_record_index .publish_hover_content,.weui-desktop-mass__content,.weui-desktop-mass,.weui-desktop-mass__item,.publish_record,.publish_list_item,.js_publish_item,.mass_item,.weui-desktop-publish__item,[class*=publish-record],[class*=publish_item],tr,li,article')
      .filter(row=>exact(row,'a,[class*=title],h3,h4').length&&
        (/已发表|发表成功|审核中|审核失败|已发布|发表失败|审核不通过|已删除|已封禁|发布成功/.test(txt(row))||
         row.closest('[class*=mass_list],[class*=publish_list],[class*=publish-record],.weui-desktop-mass__list')));
    const records=items.filter(e=>!items.some(n=>e!==n&&e.contains(n)));
    if(records.length>1)return {kind:'ambiguous'};
    const row=records[0];
    if(row){
      const status=txt(row).replaceAll(title,'');
      if(/审核失败|审核不通过|发表失败|已删除|已封禁/.test(status))return {kind:'rejected'};
      if(/审核中|审核等待/.test(status))return {kind:'review'};
      if(!/已发表|发表成功|已发布|发布成功/.test(status))return {kind:'matched'};
      const links=[...new Set(exact(row,'a[href]').filter(n=>/^(https?:)$/.test(n.protocol)&&n.host===location.host&&
        !n.username&&!n.password&&/^\/s(?:\/|$)/.test(n.pathname)&&
        ![...new URL(n.href).searchParams.keys()].some(k=>/^(tempkey|ticket|preview|token|authkey|pass_ticket|key|uin|appmsgid|access_token)$/i.test(k)))
        .map(n=>n.href.replace(/^http:/,'https:')))];
      if(links.length===1)return {kind:'found',url:links[0]};
      return {kind:'matched'};
    }
    const link=button(document,/^(发表记录|已发表|发布记录|发表管理)$/);
    if(link&&!link.closest('[aria-current=page],.selected,.is_selected,.weui-desktop-menu__item_selected'))return click(link,'records-open');
    return {kind:'missing'};
  }
  if(['drafts','hover','edit'].includes(step)&&!modal&&!rootTitle){
    const recent=exact(document,'a.weui-desktop-publish__cover__title').filter(n=>{
      const panel=n.closest('.weui-desktop-panel');
      return panel&&txt(panel).includes('全部草稿')&&!txt(panel).includes('发表记录')||
        location.pathname==='/cgi-bin/appmsgdraft'&&!n.closest('.publish_record_index');
    });
    if(recent.length>1)return {kind:'ambiguous'};
    if(recent.length){
      const card=recent[0].closest('.weui-desktop-card');
      if(!card||all(card,'a.weui-desktop-publish__cover__title').length!==1)return {kind:'blocked'};
      if(step==='drafts')return {kind:'recent'};
      if(step==='hover'){
        card.scrollIntoView({block:'center',behavior:'instant'});
        const r=card.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;
        return card.contains(document.elementFromPoint(x,y))?{kind:'hover',x,y}:{kind:'blocked'};
      }
      const actions=clean(card,'a.weui-desktop-icon-btn').filter(n=>compact(n.parentElement.textContent)==='编辑');
      if(!actions.length)return {kind:'missing'};
      return actions.length===1?click(actions[0],'editing'):{kind:'ambiguous'};
    }
  }
  if(step==='hover')return {kind:'none'};
  if(step==='drafts'){
    if(modal)return {kind:'blocked'};
    const go=button(document,/^(草稿箱|图文草稿|全部草稿)$/);
    if(go&&!go.closest('[aria-current=page],.selected,.is_selected,.weui-desktop-menu__item_selected'))return click(go,'drafts-open');
    return {kind:'missing'};
  }
  if(step==='edit'){
    if(modal)return {kind:'blocked'};
    if(rootTitle)return {kind:sameDraft()?'editor':'missing'};
    const cards=clean(document,'.weui-desktop-card,.weui-desktop-appmsg,.weui-desktop-appmsg__cover,.weui-desktop-card__inner,.appmsg,.appmsg_item,.draft_item,[class*=draft-card],.js_appmsgitem,article,li,tr')
      .filter(n=>exact(n,'a,[class*=title],h2,h3,h4').length);
    const matches=cards.filter(e=>!cards.some(n=>n!==e&&e.contains(n)));
    if(matches.length!==1)return {kind:matches.length?'ambiguous':'missing'};
    const card=matches[0];
    const titles=exact(card,'a,[class*=title],h2,h3,h4');
    const top=single(titles.filter(n=>!titles.some(o=>n!==o&&o.contains(n))));
    const parent=card.closest('.weui-desktop-card,.weui-desktop-appmsg,.appmsg,.draft_item,article')||card;
    const edit=button(parent,/^(编辑|继续编辑|编辑图文)$/)||
      single(clean(parent,'[title="编辑"],[aria-label="编辑"],a[href*="appmsg_edit"]'));
    if(!edit&&top?.matches('a.weui-desktop-publish__cover__title'))return {kind:'blocked'};
    if(!top||!edit&&!top.closest('a[href*="appmsg_edit"]')&&!top.closest('.weui-desktop-appmsg__cover,.weui-desktop-card__inner,[role=button]'))return {kind:'blocked'};
    return click(edit||top.closest('a,[role=button]')||top,'editing');
  }
  if(!sameDraft())return {kind:rootTitle?'mismatch':'missing'};
  if(step==='editor')return {kind:'editor'};
  // Do not infer a declaration from the manuscript or its disclosure footer.
  function declared(){
    if(!proof.aiGenerated||!modern)return true;
    const ui=clean(document,'div,span,label,p,section,li').filter(n=>n.textContent.includes('创作来源'));
    return ui.some(n=>!n.querySelector('.ProseMirror,textarea')&&txt(n).includes('创作来源含AI生成内容'));
  }
  if(step==='source'){
    if(declared()&&!modal)return {kind:'declared'};
    if(!modal){
      const link=single(clean(document,'a,button,[role=button],span').filter(n=>txt(n)==='去声明'&&
        [n.parentElement,n.parentElement?.parentElement,n.parentElement?.parentElement?.parentElement]
          .some(p=>/^创作来源.{0,36}去声明/.test(txt(p)))));
      return link?click(link,'source-open'):{kind:'blocked'};
    }
    if(!/创作来源/.test(label)||/同意|授权|原创声明|群发/.test(label))return {kind:'blocked'};
    const ai=single(all(modal,'label').filter(n=>txt(n)==='含AI生成内容'));
    const box=ai?.querySelector('input[type=radio],input[type=checkbox]');
    if(!box||box.disabled||box.indeterminate||[...modal.querySelectorAll('input:checked')].some(i=>i!==box))return {kind:'blocked'};
    if(!box.checked)return click(ai,'source-chosen');
    return click(button(modal,/^(确认|确定|完成)$/),'source-saved');
  }
  if(!declared())return {kind:'blocked'};
  if(!modal){
    if(step!=='panel')return {kind:'missing'};
    // Only the regular editor's settings opener. Never a mass send button,
    // generic submit on a page we did not create, or native browser dialog.
    const triggers=clean(document,'.tool_bar #js_send > button[type=button],#js_send_publish,#js_send_publish_btn,#js_submit[aria-haspopup=dialog],.appmsg_edit_action button,.appmsg_edit_action .weui-desktop-btn,.appmsg_edit_action a,.appmsg_edit_footer button,.editor-bottom-bar button,button[aria-haspopup=dialog],[role=button][aria-haspopup=dialog],a[aria-haspopup=dialog]')
      .filter(e=>enabled(e)&&/^(发表|发布|发表设置|发布设置|发表文章)$/.test(txt(e))&&!e.closest('form[action*="mass"]'));
    const open=single(triggers)||(!triggers.length&&location.pathname.endsWith('/appmsg_edit') &&
      !clean(document,'button,[role=button]').some(n=>/群发/.test(txt(n)))?button(document,/^发表$/):null);
    return open?click(open,'opening'):{kind:'blocked'};
  }
  if(step==='choose'&&/是否声明原创|原创声明|声明原创/.test(label)&&!/创作来源|生成式|AI|协议|授权|声明来源|群发|版权/i.test(label)){
    const skip=button(modal,/^(不声明原创|暂不声明原创|不声明|放弃声明原创)$/);
    if(skip)return click(skip,'no-original');
  }
  if(/定时至|定时于|群发并发表|发表并群发|确认群发|确定群发|发送给全部|付费阅读已开启|多图文|确认原创|声明原创|勾选.*同意|风险提示/.test(label))return {kind:'blocked'};
  const modalTitles=all(modal,'.weui-desktop-appmsg__title,.appmsg_title,.article-title');
  if(modalTitles.length>1||modalTitles.some(e=>txt(e)!==title))return {kind:'mismatch'};
  if(modern||modal.querySelector('.mass_send__notify')){
    // WeChat's native inputs can be transparent. Check the actual inputs,
    // rendered switch and field labels separately, including the hidden state.
    const controls=[...modal.querySelectorAll('input')];
    const [notify,timer]=controls;
    const field=n=>n?.closest('.weui-desktop-form__control-group');
    if(!modern||controls.length!==2||controls.some(i=>i.type!=='checkbox'||i.disabled||i.indeterminate||
        !i.getClientRects().length||getComputedStyle(i).visibility!=='visible')||
        notify!==modal.querySelector('.mass_send__notify input')||!txt(field(notify)).startsWith('群发通知')||
        txt(field(timer))!=='定时发表'||timer.checked||!/^发表群发通知/.test(label))return {kind:'unsafe'};
    const track=notify.nextElementSibling;
    if(!visible(track))return {kind:'unsafe'};
    if(step==='choose'&&notify.checked){
      const r=track.getBoundingClientRect(),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
      if(!hit||!notify.closest('.mass_send__notify').contains(hit))return {kind:'unsafe'};
      notify.click();
      return {kind:'disabled'};
    }
    if(notify.checked||txt(field(notify))!=='群发通知'||modal.querySelector('input:checked,[aria-checked=true]')||
       getComputedStyle(track).backgroundColor!=='rgb(177, 178, 179)'||
       !/^发表群发通知北京时间\d{1,2}月\d{1,2}日还有\d+次通知次数定时发表发表取消$/.test(label)||label.includes('分组通知'))return {kind:'unsafe'};
    const publish=button(modal,/^发表$/);
    if(!publish?.matches('button.weui-desktop-btn_primary'))return {kind:'unsafe'};
    return step==='commit'?click(publish,'clicked'):{kind:'safe'};
  }
  const switches=clean(modal,'[role=switch],[role=checkbox],input[type=checkbox],.weui-desktop-switch,.weui-desktop-form__check-label,.weui-desktop-switch__label,label').filter(e=>{
    const field=e.closest('label,.weui-desktop-form__control-group,.weui-desktop-form__check-label,.form-item,.switch-row')||e.parentElement;
    return /群发通知|通知粉丝|发送通知给粉丝|群发给粉丝|推送给粉丝/.test(compact(e.getAttribute('aria-label'))||txt(field));
  });
  const opt=single(switches.filter(n=>!switches.some(other=>n!==other&&n.contains(other))));
  const checked=e=>{
    const box=e.matches('input')?e:e.querySelector('input[type=checkbox],input[type=radio]');
    if(box)return box.indeterminate?null:box.checked;
    const prop=e.getAttribute('aria-checked');
    if(prop==='true'||prop==='false')return prop==='true';
    if(e.matches('.weui-desktop-switch')){
      if(e.matches('.weui-desktop-switch_checked,.weui-desktop-switch_on,.is_checked,.is-on,.on,.checked'))return true;
      if(e.matches('.weui-desktop-switch_off,.is-off,.off,.unchecked'))return false;
      // A new theme or missing state must never be read as "off".
    }
    return null;
  };
  const notify=opt?checked(opt):null;
  if(step==='choose'&&notify===true)return click(opt,'disabled');
  if(switches.length&&(!opt||notify!==false))return {kind:'unsafe'};
  const exclusive=button(modal,/^(仅发表|仅发布|只发表|发表不群发|发表但不群发|发表（不群发）|发表且不通知粉丝)$/);
  const noPush=/(?:本次发表|本次发布|本次|本文|仅发表|仅发布|发表后|发布后)(?:，|将|，将|：)?(?:不群发|不会群发|不通知粉丝|不会通知粉丝|不向粉丝发送通知|不推送给粉丝)/.test(label)
    && !/是否|如需|如果|可以|如不|若|可选|需要|仍然|也会|已开启|以便|选择后|取消后/.test(label);
  if(!exclusive&&!noPush&&notify!==false)return {kind:'unsafe'};
  if(!exclusive&&/(?:将|会|同步|同时|本次)(?:向|给)?(?:全部)?粉丝(?:群发|发送)|将群发|会向所有/.test(label))return {kind:'unsafe'};
  if(clean(modal,'input:checked,[aria-checked=true]').some(e=>/群发|通知粉丝|定时|推送|原创/.test(txt(e.closest('label')||e.parentElement))))return {kind:'unsafe'};
  const final=exclusive||button(modal,/^(发表|发布|确定发表|确认发表|立即发表|确认发布)$/);
  if(!final)return {kind:'blocked'};
  if(step==='commit')return click(final,'clicked');
  return {kind:'safe'};
}
