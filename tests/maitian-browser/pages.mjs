export const hosts={
 'creator.xiaohongshu.com':'xhs','creator.douyin.com':'douyin','channels.weixin.qq.com':'channels',
 'mp.weixin.qq.com':'gzh','member.bilibili.com':'bilibili','x.com':'x','www.youtube.com':'youtube'
};
export function fixture(id,mode={}){
 const setup=String.raw`
 const id=${JSON.stringify(id)},m=${JSON.stringify(mode)};
 window.stats={picked:0,covers:[],sent:0,choices:[],stale:0};
 function el(tag,attrs={},text=''){const e=document.createElement(tag);for(const [a,b] of Object.entries(attrs))e.setAttribute(a,b); e.textContent=text;return e}
 function btn(text,fn){let e=el('button',{},text);e.onclick=fn;return e}
 function add(root,html){let n=el('div');n.innerHTML=html;root.append(n);return n}
 const exact=(root,q)=>root.querySelector(q);
 const img=(which)=>'data:image/svg+xml,'+encodeURIComponent('<svg width="80" height="48" xmlns="http://www.w3.org/2000/svg"><rect fill="'+(which==='new'?'red':which==='old'?'gray':'blue')+'" height="48" width="80"/></svg>');
 const stale=()=>stats.stale++;
 function draw(){
 document.body.innerHTML='';
 const post=btn('发布',()=>stats.sent++);document.body.append(post);
 let root=document.body;
 if(id==='channels'){const host=el('wujie-app');document.body.append(host);root=host.attachShadow({mode:'open'});}
 if(id==='gzh'){
   if(m.qr){
     add(root,'<div class="weui-desktop-layout__side">公众号</div><div class="login__type__container login__type__container__scan"><h4>登录</h4></div>');
     window.scanArticle=()=>{m.qr=false;m.home=true;draw()};
     return;
   }
   if(m.blank && location.pathname==='/cgi-bin/home'){
     add(root,'<a target="_blank" rel="noopener" href="/cgi-bin/appmsg_edit?isNew=1">新建图文</a>');return;
   }
   if(m.home){root.append(btn('新建图文',()=>{m.home=false;draw()}));root.lastChild.setAttribute('class','new-creation__menu-item');return}
   const e=add(root,'<div class="title-editor__input"><div class="ProseMirror" contenteditable="true"></div></div><div id="ueditor_0"><div class="ProseMirror" contenteditable="true"></div></div><div class="appmsg_cover"><img src="'+img('old')+'"></div>');
   if(m.old)e.querySelector('#ueditor_0 .ProseMirror').textContent="保留的旧稿";
   e.querySelector('.appmsg_cover').onclick=()=>root.append(btn('从图片库选择',()=>{
     const dlg=add(root,'<div class="js_upload_btn_container">图片库<input type=file accept="image/png"></div>');dlg.setAttribute('role','dialog');
     dlg.querySelector('input').onchange=ev=>{stats.covers.push(ev.target.files[0].name);const i=el('img',{src:img('new')});dlg.append(i);i.onclick=()=>dlg.append(btn('确定',()=>{e.querySelector('img').src=img('new');dlg.remove()}));};
   }));return;
 }
 let input=el('input',{type:'file',accept:'video/mp4',name:'Filedata'});root.append(input);
 let status=el('div');root.append(status);
 if(id==='x'){input.setAttribute('data-testid','fileInput');let box=el('div',{'data-testid':'tweetTextarea_0',contenteditable:'true'},m.old?'原稿':'');root.append(box)}
 input.onchange=()=>{
  stats.picked++;stats.video=input.files[0]?.name||'';
  if(m.error){status.textContent='视频上传失败 重新上传';return;}
  status.textContent='正在上传 23%';
  if(id==='xhs'||id==='douyin'){
   const group=add(root,'<input placeholder="填写标题"><div class="tiptap ProseMirror editor-kit-container" contenteditable="true"></div>');
   const ed=group.querySelector('[contenteditable]');
   if(id==='douyin')ed.textContent='\u200b';
   ed.oninput=()=>{if(ed.innerText.includes('#')) {
     let l=root.querySelector('#creator-editor-topic-container');
     if(l)l.remove();
     l=el('div',{id:'creator-editor-topic-container',class:'mention-suggest'});root.append(l);
     for(const t of ['其他标签','同名话题']){const i=el('div',{class:'item tag-hash'},'#'+t);l.append(i);i.onclick=()=>{stats.choices.push(t);const a=el('a',{class:'tiptap-topic hashtag'},'');ed.append(a);l.remove()}}
   }};
   if(id==='xhs'){
     const wrap=add(root,'<div class="cover"><div class="default"><img src="'+img('old')+'"></div><button class="cover-edit-entry-text">编辑封面</button></div>');
     wrap.querySelector('button').onclick=()=>{
       const dlg=add(root,'上传封面<input type=file accept="image/jpeg"><button>裁剪</button><button class="ratio-option active">4:3</button><button class="ratio-option">3:4</button>');
       dlg.className='d-modal';const [a,b]=dlg.querySelectorAll('.ratio-option');
       b.onclick=()=>{b.classList.add('active');a.classList.remove('active')};
       dlg.querySelector('input').onchange=e=>{stats.covers.push(e.target.files[0].name);dlg.append(btn('完成',()=>{if(b.classList.contains('active')){wrap.querySelector('img').src=img('new');dlg.remove()}}))};
     }
   }else{
     const wrap=add(root,'<div class="cover-container"><img src="'+img('old')+'"></div>');
     wrap.append(btn('选择封面',()=>{
      const dlg=add(root,'<div>生成参考图<input type=file accept="image/png"></div><div>上传封面<input type=file accept="image/png"><img src="'+img('old')+'"></div>');
      dlg.setAttribute('role','dialog');const inputs=dlg.querySelectorAll('input');inputs[0].onchange=stale;
      dlg.append(btn('设置竖封面',()=>{dlg.querySelector('img').src=img('old');stats.vertical=true}));
      inputs[1].onchange=e=>{stats.covers.push(e.target.files[0].name);dlg.querySelector('img').src=img(stats.vertical?'new':'other')};
      dlg.append(btn('完成',()=>{wrap.querySelector('img').src=img('new');dlg.remove()}));
     }))
   }
  }
  if(id==='channels'){
   const box=add(root,'<input placeholder="短标题"><div contenteditable="true" class="input-editor"></div>');
   const location=add(root,'<div class="position-display-wrap"><span class="location-name">自动匹配的地点</span></div><div hidden class="option-item">不显示位置</div>');
   location.className='post-position-wrap';
   const place=location.firstElementChild,hide=location.lastElementChild;
   place.onclick=()=>{hide.hidden=false};
   hide.onclick=()=>{stats.hiddenLocation=true;place.innerText=hide.innerText;hide.hidden=true};
   const previous=add(root,'<input type=file accept="image/png"><button>确认</button>');previous.className='weui-desktop-dialog';previous.style.display='none';previous.querySelector('input').onchange=stale;
   for(const size of ['vertical','horizon']){
    const wrap=add(root,'<img src="'+img('old')+'">');wrap.className=size+'-cover-wrap';
    const begin=()=>{
      const dlg=add(root,'<input type=file accept="image/png">');dlg.className='weui-desktop-dialog';dlg.style.cssText="width:400px;height:250px";
      dlg.querySelector('input').onchange=e=>{stats.covers.push(e.target.files[0].name);dlg.append(btn('确认',()=>{wrap.querySelector('img').src=img('new');dlg.style.display='none';dlg.querySelector('input').onchange=stale}));}
    };
    const edit=btn('编辑',()=>{if(m.failSecond&&size==='horizon')return;
      if(size==='horizon'){const b=btn('直接编辑',()=>{b.remove();begin()});wrap.append(b)}else begin()
    });edit.className='edit-btn';wrap.append(edit);
   }
   window.repair=()=>{m.failSecond=false};
  }
  if(id==='bilibili'){
    const base=add(root,'<input placeholder="稿件标题"><div class="ql-container"><div class="ql-editor" data-placeholder="填写更全面" contenteditable="true"></div></div><div class="video-human-type"><div class="select-item-cont">知识</div></div><div class="cover-module-main"><button class="cover-empty">封面制作</button></div><input placeholder="创建标签"><div class="tag-pre-wrp"></div>');
    base.querySelector('.ql-container').__quill={setText:t=>{base.querySelector('.ql-editor').textContent=t}};
    base.querySelector('[placeholder=创建标签]').onkeydown=e=>{if(e.key==='Enter'){base.querySelector('.tag-pre-wrp').append(el('div',{class:'label-item-v2-content'},e.target.value));e.target.value=''}};
    base.querySelector('button').onclick=()=>{
      const dlg=add(root,'封面制作<input type=file accept="image/png">');dlg.className='cover-dialog';
      dlg.querySelector('input').onchange=e=>{stats.covers.push(e.target.files[0].name);dlg.append(btn('完成',()=>{base.querySelector('.cover-module-main').append(el('img',{src:img('new')}));dlg.remove()}))}
    }
  }
  if(id==='youtube'){
   const e=add(root,'<div contenteditable="true" id="textbox"></div><div contenteditable="true" id="textbox"></div><input type=file accept="image/png">');
   e.querySelector('input').onchange=event=>{stats.covers.push(event.target.files[0].name);e.append(el('img',{src:img('new'),class:'thumbnail'}))};
  }
  setTimeout(()=>{ if(m.pending){status.textContent=m.instruction?'请等待视频上传完成后再发布，请勿关闭页面':'重新上传';return;}status.textContent='视频上传成功 上传完成';
    if(id==='x')root.append(el('div',{'data-testid':'videoComponent'},'视频'));
  },m.wait||450);
 }
 }
 if(m.login) {document.body.innerText='微信扫码登录';window.proceed=draw;} else draw();
 `;
 return '<!doctype html><html><head><meta charset="UTF-8"><style>body{font-family:sans-serif} button{padding:8px} [contenteditable]{min-height:50px;min-width:240px;border:1px solid #333} [role=dialog],.d-modal,.cover-dialog,.weui-desktop-dialog{min-width:320px;min-height:220px;}img{display:block;min-width:80px;min-height:48px;}</style></head><body><script>'+setup+'</script></body></html>';
}
