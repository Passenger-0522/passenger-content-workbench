import { PageHeader } from './ui/PageHeader';
import React, { useState, useEffect, useRef } from 'react';
import { FolderPlus, Plus, CheckCircle2, AlertTriangle, Copy, Check, Eye, Upload, Video, Image as ImageIcon, CheckSquare, FileDown, ArrowDownToLine } from 'lucide-react';
import type { ContentProject, PlatformVariant, PlatformType, VariantFormat, VariantCover, ChannelsCoverProfile } from '../types';
import { api, checkedTexts, copyChecked } from '../api';
import { RedactionGuardPanel } from './RedactionGuardPanel';
import { useToast } from './ToastProvider';
import { CopywritingScannerBar } from './CopywritingScannerBar';
import { PLATFORM_LABELS, PLATFORM_ALLOWED_FORMATS, FORMAT_LABELS, createDefaultChannelsProfiles } from './project-studio/constants';
import { generateWeChatHtml, downloadGzhPackage } from './project-studio/wechatHtml';
import { ProjectListSidebar } from './project-studio/ProjectListSidebar';
import { MasterDraftCard } from './project-studio/MasterDraftCard';
import { ChannelsCoverPanel } from './project-studio/ChannelsCoverPanel';
import { MultiCardComposerPanel } from './project-studio/MultiCardComposerPanel';
import { ProjectModals } from './project-studio/ProjectModals';

interface ProjectStudioProps {
  onRefreshKpi?: () => void; initialProjectId?: string | null; initialPlatform?: PlatformType;
  initialProjects?: ContentProject[]; onOpenInMaitian?: (projectId: string) => void;
}
const PLATFORMS: PlatformType[] = ['x', 'xiaohongshu', 'gzh', 'douyin', 'channels'];

export const ProjectStudio: React.FC<ProjectStudioProps> = ({
  onRefreshKpi, initialProjectId, initialPlatform, initialProjects, onOpenInMaitian,
}) => {
  const { showToast } = useToast();
  const [projects, setProjects] = useState<ContentProject[]>(initialProjects || []);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(initialProjectId || initialProjects?.[0]?.id || null);
  const [selectedPlatform, setSelectedPlatform] = useState<PlatformType>(initialPlatform || 'x');
  const [selectedVariantId, setSelectedVariantId] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(!initialProjects?.length);

  const [newProj, setNewProj] = useState({ open: false, title: '', master: '' });
  const [revModal, setRevModal] = useState({ open: false, note: '', content: '' });
  const [editingTitle, setEditingTitle] = useState('');
  const [editingContent, setEditingContent] = useState('');
  const [reviewed, setReviewed] = useState<Partial<PlatformVariant>>({});
  const [isSaving, setIsSaving] = useState(false);
  const [copied, setCopied] = useState<'none' | 'text' | 'html'>('none');
  const [gzhViewMode, setGzhViewMode] = useState<'edit' | 'preview'>('edit');
  const [isUploadingMedia, setIsUploadingMedia] = useState(false);
  const [isAddingVariantFormat, setIsAddingVariantFormat] = useState(false);
  const [confirmingVariant, setConfirmingVariant] = useState<PlatformVariant | null>(null);
  const [publishUrl, setPublishUrl] = useState('');
  const [channelsProfiles, setChannelsProfiles] = useState<ChannelsCoverProfile[]>(createDefaultChannelsProfiles());
  const [cardTexts, setCardTexts] = useState<Record<string, string>>({});
  const [isExportingMaitian, setIsExportingMaitian] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const patchProject = (id: string, fn: (p: ContentProject) => ContentProject) => setProjects(prev => prev.map(p => (p.id === id ? fn(p) : p)));
  const replaceVariant = (pid: string, v: PlatformVariant) => patchProject(pid, p => ({ ...p, variants: p.variants.map(x => (x.id === v.id ? v : x)) }));

  const loadProjects = async () => {
    try {
      setIsLoading(true);
      const list = await api.getProjects();
      setProjects(list);
      if (list.length && !selectedProjectId) setSelectedProjectId(list[0].id);
    } catch (e) { console.error('Failed to load projects:', e); }
    finally { setIsLoading(false); }
  };

  useEffect(() => {
    if (initialProjects?.length) { setProjects(initialProjects); if (!selectedProjectId) setSelectedProjectId(initialProjects[0].id); setIsLoading(false); }
    else loadProjects();
  }, []);
  useEffect(() => { if (initialProjectId) setSelectedProjectId(initialProjectId); }, [initialProjectId]);
  useEffect(() => { if (initialPlatform) setSelectedPlatform(initialPlatform); }, [initialPlatform]);

  const currentProject = projects.find(p => p.id === selectedProjectId) || null;
  const currentVariants = currentProject?.variants || [];
  const platformVariants = currentVariants.filter(v => v.platform === selectedPlatform);
  const currentVariant = platformVariants.find(v => v.id === selectedVariantId) || platformVariants[0] || null;

  useEffect(() => {
    setReviewed({});
    if (currentVariant) {
      setEditingContent(currentVariant.content || '');
      setEditingTitle(currentVariant.title || '');
      setCardTexts(currentVariant.cardPageTexts || {});
      setChannelsProfiles(
        currentVariant.channelsProfiles?.length
          ? currentVariant.channelsProfiles
          : createDefaultChannelsProfiles(
              currentVariant.covers?.find(c => c.usage === 'channels_vertical')?.id || '',
              currentVariant.covers?.find(c => c.usage === 'channels_horizontal')?.id || ''
            )
      );
      if (selectedVariantId !== currentVariant.id) setSelectedVariantId(currentVariant.id);
    } else {
      setEditingContent(currentProject?.masterDraft.revisions?.[0]?.content || '');
      setEditingTitle(currentProject?.title || '');
      setCardTexts({});
      setSelectedVariantId(null);
    }
  }, [currentVariant?.id, selectedPlatform, selectedProjectId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's' && currentProject) { e.preventDefault(); handleSaveVariantDraft(); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const handleCreateProject = async () => {
    if (!newProj.title.trim() || !newProj.master.trim()) return showToast('请填写项目标题与母稿正文', 'warning');
    try {
      const p = await api.createProject({ title: newProj.title, masterContent: newProj.master });
      setProjects([p, ...projects]); setSelectedProjectId(p.id);
      setNewProj({ open: false, title: '', master: '' });
      showToast(`已创建项目「${p.title}」`, 'success'); onRefreshKpi?.();
    } catch (err: any) { showToast('创建项目失败: ' + err.message, 'error'); }
  };

  const handleDeleteProject = async (proj: ContentProject) => {
    if (!window.confirm(`确认删除项目「${proj.title}」及其关联变体吗？此操作不可恢复。`)) return;
    try {
      await api.deleteProject(proj.id);
      const next = projects.filter(item => item.id !== proj.id);
      setProjects(next);
      if (selectedProjectId === proj.id) setSelectedProjectId(next[0]?.id || null);
      showToast('项目已删除', 'info'); onRefreshKpi?.();
    } catch (err: any) { showToast('删除项目失败: ' + err.message, 'error'); }
  };

  const handleToggleLock = async () => {
    if (!currentProject) return;
    const locked = currentProject.masterDraft.revisions?.some(r => r.locked);
    const revisions = currentProject.masterDraft.revisions.map((r, i) => (i === 0 ? { ...r, locked: !locked } : r));
    try {
      const res = await api.updateProject(currentProject.id, { masterDraft: { ...currentProject.masterDraft, revisions } });
      patchProject(res.id, () => res);
      showToast(!locked ? '母稿已锁定保护' : '母稿已解除锁定', 'info');
    } catch (e: any) { showToast('锁定状态切换失败: ' + e.message, 'error'); }
  };

  const handleAddRevision = async () => {
    if (!currentProject || !revModal.content.trim()) return;
    try {
      const res = await api.addProjectRevision(currentProject.id, revModal.content, 'user', revModal.note || '人工确认正文修订');
      patchProject(res.id, () => res);
      setRevModal({ open: false, note: '', content: '' });
      showToast(`已保存最新权威修订 Rev ${res.masterDraft.currentRev}`, 'success');
    } catch (e: any) { showToast('添加修订失败: ' + e.message, 'error'); }
  };

  const handleAddNewFormatVariant = async (format: VariantFormat) => {
    if (!currentProject) return;
    try {
      const newVar = await api.addVariant(currentProject.id, {
        platform: selectedPlatform, format, title: currentProject.title, candidateTitles: [currentProject.title],
        content: currentProject.masterDraft.revisions?.[0]?.content || '', tags: ['实操'], covers: [], status: 'draft',
      });
      patchProject(currentProject.id, p => ({ ...p, variants: [...(p.variants || []), newVar] }));
      setSelectedVariantId(newVar.id); setIsAddingVariantFormat(false);
      showToast(`已创建 ${FORMAT_LABELS[format]?.name || format} 变体`, 'success');
    } catch (e: any) { showToast('添加格式变体失败: ' + e.message, 'error'); }
  };

  const saveVariant = async (targetStatus: 'draft' | 'ready') => {
    if (!currentProject || isSaving) return;
    if (targetStatus === 'ready') {
      if (!currentVariant) return;
      const validCovers = (currentVariant.covers || []).filter(c => c.verifiedOnDisk || c.url);
      if ((currentVariant.format === 'image_text' || currentVariant.format === 'image_combo') && !validCovers.length)
        return showToast('无法标记就绪：图文变体需至少上传 1 张真实图片素材', 'warning');
      if (currentVariant.format === 'video') {
        if (!validCovers.length) return showToast('无法标记就绪：视频变体需提供视频封面图片', 'warning');
        if (!currentVariant.videoUrl && !currentVariant.videoPath && !currentProject.baseVideo)
          return showToast('无法标记就绪：视频变体需上传视频素材或复用项目视频', 'warning');
      }
    }
    setIsSaving(true);
    try {
      if (currentVariant) {
        const status = targetStatus === 'ready' ? 'ready' : currentVariant.status === 'published' ? 'published' : 'draft';
        const updated = await api.updateVariant(currentProject.id, currentVariant.id, {
          ...reviewed, title: editingTitle, content: editingContent, status,
          covers: currentVariant.covers || [], cardPageTexts: cardTexts, channelsProfiles,
        });
        replaceVariant(currentProject.id, updated);
      } else {
        const created = await api.addVariant(currentProject.id, {
          platform: selectedPlatform, format: PLATFORM_ALLOWED_FORMATS[selectedPlatform][0],
          title: editingTitle, candidateTitles: [editingTitle], content: editingContent,
          tags: ['实操'], covers: [], status: 'draft', cardPageTexts: cardTexts, channelsProfiles,
        });
        patchProject(currentProject.id, p => ({ ...p, variants: [...(p.variants || []), created] }));
        setSelectedVariantId(created.id);
      }
      showToast(targetStatus === 'ready' ? '变体素材已齐套，已标记为「已就绪 (Ready)」' : '草稿已保存 (⌘S)', 'success');
      if (targetStatus === 'ready') onRefreshKpi?.();
      return true;
    } catch (e: any) { showToast((targetStatus === 'ready' ? '标记就绪失败: ' : '保存失败: ') + e.message, 'error'); }
    finally { setIsSaving(false); }
  };
  const handleSaveVariantDraft = () => saveVariant('draft');

  const handleUpdateCovers = (newCovers: VariantCover[]) => {
    if (!currentProject || !currentVariant) return;
    replaceVariant(currentProject.id, { ...currentVariant, covers: newCovers });
    api.updateVariant(currentProject.id, currentVariant.id, { covers: newCovers }).catch(console.error);
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !currentProject || !currentVariant) return;
    setIsUploadingMedia(true);
    try {
      const isVid = file.type.startsWith('video/') || /\.(mp4|mov|webm|mkv)$/i.test(file.name);
      if (isVid) {
        const res = await api.uploadVideo(file);
        const baseVideo = { id: res.assetId, url: res.url, path: res.path, name: res.filename };
        await api.updateVariant(currentProject.id, currentVariant.id, { videoUrl: res.url, videoPath: res.path, videoId: res.assetId, videoName: res.filename });
        const saved = await api.updateProject(currentProject.id, { baseVideo });
        patchProject(currentProject.id, () => saved);
        onRefreshKpi?.();
        showToast(`视频「${file.name}」已上传并通过完整性校验`, 'success');
      } else {
        const image = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(new Error('本机读取图片失败'));
          reader.readAsDataURL(file);
        });
        const res = await api.uploadMedia(file.name, image, 'image');
        const newCover: VariantCover = {
          id: res.assetId, name: file.name, usage: selectedPlatform === 'channels' ? 'channels_vertical' : 'primary',
          ratio: res.ratio || (res.width && res.height ? `${res.width}:${res.height}` : '3:4'),
          url: res.url, prompt: '', verifiedOnDisk: true, width: res.width, height: res.height,
        };
        const updated = await api.updateVariant(currentProject.id, currentVariant.id, { covers: [...(currentVariant.covers || []), newCover] });
        replaceVariant(currentProject.id, updated);
        showToast(`图片「${file.name}」已落盘 (${res.width}×${res.height})`, 'success');
      }
    } catch (err: any) { showToast('素材上传失败: ' + err.message, 'error'); }
    finally { setIsUploadingMedia(false); if (fileInputRef.current) fileInputRef.current.value = ''; }
  };

  const reviewKeys = ['candidateTitles', 'tags', 'threadPosts', 'cardTexts'] as const;
  const reviewLabels = ['备选标题', '标签', '串文', '卡片'];
  const reviewFields = reviewKeys.flatMap((key, i) => (reviewed[key] || currentVariant?.[key] || [])
    .map((value, j) => ({ value, label: reviewLabels[i] + ' ' + (j + 1) })));
  const applyReview = ([title, content, ...other]: string[]) => {
    setEditingTitle(title); setEditingContent(content);
    const next: Partial<PlatformVariant> = {};
    let idx = 0;
    for (const key of reviewKeys) {
      const values = reviewed[key] || currentVariant?.[key];
      if (values) next[key] = values.map(() => other[idx++]);
    }
    setReviewed(next);
    setCardTexts(Object.fromEntries(Object.keys(cardTexts).map(key => [key, other[idx++]])));
  };
  const handleCopyPlain = async () => {
    try {
      await copyChecked(editingContent);
      setCopied('text'); setTimeout(() => setCopied('none'), 2000);
      showToast('已复制纯文本到剪贴板', 'success');
    } catch (e: any) { showToast(e.message, 'error'); }
  };
  const handleCopyGzhRich = async () => {
    if (!editingContent) return;
    const rich = generateWeChatHtml(editingTitle, editingContent, currentVariant?.covers || []);
    try {
      const [plain, html] = await checkedTexts([editingContent, rich]);
      try {
        await navigator.clipboard.write([new window.ClipboardItem({
          'text/plain': new Blob([plain], { type: 'text/plain' }),
          'text/html': new Blob([html], { type: 'text/html' }),
        })]);
      } catch {
        await navigator.clipboard.writeText(plain);
        return showToast('已降级复制经复核的纯文本', 'info');
      }
      setCopied('html'); setTimeout(() => setCopied('none'), 2500);
      showToast('公众号富文本已复制，可直接在公众号后台粘贴', 'success');
    } catch (e: any) { showToast(e.message, 'error'); }
  };

  const handleConfirmPublish = async () => {
    if (!currentProject || !confirmingVariant) return;
    try {
      await api.confirmPublish(currentProject.id, confirmingVariant.id, publishUrl.trim() || undefined);
      showToast('发布确认成功！已计入今日真实发布 KPI (+1)', 'success');
      setConfirmingVariant(null); setPublishUrl(''); loadProjects(); onRefreshKpi?.();
    } catch (e: any) { showToast('发布确认失败: ' + e.message, 'error'); }
  };

  const needsSave = currentVariant
    ? editingTitle !== (currentVariant.title || '') || editingContent !== (currentVariant.content || '') || Object.keys(reviewed).length > 0
    : currentProject && (editingTitle !== (currentProject.title || '') || editingContent !== (currentProject.masterDraft.revisions?.[0]?.content || ''));
  const handleSendToMaitian = async () => {
    if (!currentProject) return showToast('请先选择一个内容项目', 'warning');
    if (isSaving || isUploadingMedia) return;
    if (needsSave && !(await saveVariant('draft'))) return;
    if (onOpenInMaitian) {
      onOpenInMaitian(currentProject.id);
      // Keep the project list in sync when returning from distribution.
      onRefreshKpi?.();
      return;
    }
    try {
      setIsExportingMaitian(true);
      const bundle = await api.exportMaitianBundle({ projectId: currentProject.id });
      showToast(`已生成麦田发布工程包：${bundle.bundleDir}`, 'success');
    } catch (err: any) { showToast('生成麦田发布包失败: ' + (err.message || ''), 'error'); }
    finally { setIsExportingMaitian(false); }
  };

  return (
    <div className="studio-page">
      <input type="file" ref={fileInputRef} onChange={handleFileUpload} className="hidden" accept="image/png,image/jpeg,image/webp,video/mp4,video/quicktime,.mkv,video/webm" />
      <PageHeader eyebrow="内容项目 · 版本管理" title="多平台版本工坊"
        description="管理母稿与多格式变体，检查铁律、朱雀检测结果、公众号排版和视频号双封面。">
        {currentProject && (
          <button type="button" onClick={handleSendToMaitian} disabled={isExportingMaitian || isSaving || isUploadingMedia} className="btn-secondary">
            {isExportingMaitian ? '打包中...' : needsSave ? '保存并送入麦田多平台填表' : '送入麦田多平台填表'}
          </button>
        )}
        <button onClick={() => setNewProj(p => ({ ...p, open: true }))} className="btn-primary">
          <FolderPlus className="w-4 h-4" /><span>新建内容项目</span>
        </button>
      </PageHeader>

      <div className="grid grid-cols-12 gap-5">
        <ProjectListSidebar projects={projects} selectedProjectId={selectedProjectId} isLoading={isLoading} onSelectProject={setSelectedProjectId} onRefresh={loadProjects} onDeleteProject={handleDeleteProject} />

        <div className="col-span-12 lg:col-span-8 space-y-4">
          {currentProject ? (
            <>
              <MasterDraftCard project={currentProject} onToggleLock={handleToggleLock} onOpenNewRevision={() => setRevModal({ open: true, note: '', content: currentProject.masterDraft.revisions?.[0]?.content || '' })} />

              <div className="panel p-4 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-subtle pb-3">
                  <div className="segments">
                    {PLATFORMS.map(plat => {
                      const platVars = currentVariants.filter(v => v.platform === plat);
                      return (
                        <button key={plat} onClick={() => { setSelectedPlatform(plat); setSelectedVariantId(platVars[0]?.id || null); }} className={`px-3 py-1.5 rounded-xl text-xs font-semibold flex items-center space-x-1.5 transition ${selectedPlatform === plat ? 'segment-active' : 'text-muted hover:bg-surface-hover hover:text-primary'}`}>
                          <span>{PLATFORM_LABELS[plat].name}</span>
                          {platVars.length > 0 && <span className="text-[11px] px-1.5 rounded-full bg-surface-hover text-secondary tabular-nums">{platVars.length}</span>}
                          {platVars.some(v => v.status === 'published') && <CheckCircle2 className="w-3.5 h-3.5 text-success ml-0.5" />}
                        </button>
                      );
                    })}
                  </div>
                  {currentVariant && currentVariant.status !== 'published' && (
                    <button onClick={() => setConfirmingVariant(currentVariant)} className="px-3 py-1 btn-secondary">
                      <CheckCircle2 className="w-3.5 h-3.5" /><span>记录已发布</span>
                    </button>
                  )}
                </div>

                <div className="flex items-center justify-between bg-surface-subtle p-2.5 rounded-xl border border-subtle">
                  <div className="flex min-w-0 items-center space-x-2 overflow-x-auto p-0.5">
                    <span className="text-[11px] text-muted font-medium shrink-0 mr-1">{PLATFORM_LABELS[selectedPlatform].name} 变体:</span>
                    {platformVariants.map(v => {
                      const cls = v.status === 'published' ? 'text-success border-subtle bg-success/10' : v.status === 'ready' ? 'text-warning border-subtle bg-warning/10' : 'text-secondary border-strong bg-surface';
                      return (
                        <button key={v.id} onClick={() => setSelectedVariantId(v.id)} className={`px-2.5 py-1 rounded-lg text-xs font-medium border flex items-center space-x-1.5 transition shrink-0 ${currentVariant?.id === v.id ? `ring-2 ring-accent ${cls}` : `${cls} hover:border-strong`}`}>
                          <span>{FORMAT_LABELS[v.format]?.name || v.format}</span>
                          <span className="text-[11px] tabular-nums">{v.status === 'published' ? '已发布' : v.status === 'ready' ? '已就绪' : '草稿'}</span>
                        </button>
                      );
                    })}
                    {!platformVariants.length && <span className="text-xs text-muted">暂无变体，可直接编辑保存或右侧添加格式</span>}
                  </div>
                  <button onClick={() => setIsAddingVariantFormat(true)} className="px-2.5 py-1 rounded-lg bg-surface-subtle hover:bg-surface-hover text-primary text-xs font-medium flex items-center space-x-1 shrink-0 ml-2 border border-strong">
                    <Plus className="w-3.5 h-3.5" /><span>添加格式变体</span>
                  </button>
                </div>

                <div className="space-y-3">
                  <label className="block">
                    <span className="text-[11px] font-semibold text-muted block mb-1">{PLATFORM_LABELS[selectedPlatform].name} · {currentVariant ? FORMAT_LABELS[currentVariant.format]?.name : '变体'} 标题</span>
                    <input type="text" value={editingTitle} onChange={e => setEditingTitle(e.target.value)} placeholder="输入适合该平台调性的标题..." className="field" />
                  </label>

                  <RedactionGuardPanel key={currentVariant?.id || currentProject.id + selectedPlatform}
                    fields={[{ label: '标题', value: editingTitle }, { label: '正文', value: editingContent }, ...reviewFields,
                      ...Object.values(cardTexts).map((value, i) => ({ label: '分页 ' + (i + 1), value }))]}
                    onApply={applyReview} />
                  <CopywritingScannerBar content={editingContent} onChangeContent={setEditingContent} platform={selectedPlatform} format={currentVariant?.format || 'article'} compact />

                  {selectedPlatform === 'gzh' && (
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-subtle pb-2">
                      <div className="inline-flex bg-surface-subtle p-1 rounded-lg border border-subtle text-xs">
                        <button onClick={() => setGzhViewMode('edit')} className={`px-3 py-1 rounded-md font-medium ${gzhViewMode === 'edit' ? 'segment-active' : 'text-muted hover:text-primary'}`}>编辑 Markdown 正文</button>
                        <button onClick={() => setGzhViewMode('preview')} className={`px-3 py-1 rounded-md font-medium flex items-center space-x-1 ${gzhViewMode === 'preview' ? 'segment-active' : 'text-muted hover:text-primary'}`}><Eye className="w-3.5 h-3.5" /><span>公众号富文本预览</span></button>
                      </div>
                      <div className="flex items-center space-x-2">
                        <button onClick={handleCopyGzhRich} className="px-3 py-1 btn-secondary">
                          {copied === 'html' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}<span>{copied === 'html' ? '已复制富文本！' : '复制到公众号 (带排版)'}</span>
                        </button>
                        {currentVariant && <button onClick={() => downloadGzhPackage(currentProject, currentVariant)} className="px-2.5 py-1 rounded-lg bg-surface-subtle hover:bg-surface-hover text-primary text-xs font-medium flex items-center space-x-1 border border-strong"><FileDown className="w-3.5 h-3.5" /><span>导出图文包</span></button>}
                      </div>
                    </div>
                  )}

                  {selectedPlatform === 'gzh' && gzhViewMode === 'preview' ? (
                    <div className="p-4 bg-paper rounded-xl text-media border border-strong max-h-96 overflow-y-auto">
                      <div dangerouslySetInnerHTML={{ __html: generateWeChatHtml(editingTitle, editingContent, currentVariant?.covers || []) }} />
                    </div>
                  ) : (
                    <div>
                      <div className="flex flex-wrap gap-2 items-center justify-between mb-1">
                        <label className="text-[11px] font-semibold text-muted">{PLATFORM_LABELS[selectedPlatform].name} 专用发布正文</label>
                        <div className="flex items-center space-x-3">
                          <button type="button" onClick={() => { setEditingContent(currentProject.masterDraft.revisions?.[0]?.content || ''); showToast('已从最新母稿同步填入正文', 'info'); }} className="text-[11px] text-muted hover:text-primary flex items-center space-x-1"><ArrowDownToLine className="w-3 h-3" /><span>从母稿同步</span></button>
                          <button type="button" onClick={handleCopyPlain} className="text-[11px] text-accent hover:underline flex items-center space-x-1">
                            {copied === 'text' ? <Check className="w-3 h-3 text-success" /> : <Copy className="w-3 h-3" />}<span>{copied === 'text' ? '已复制' : '复制纯文本'}</span>
                          </button>
                        </div>
                      </div>
                      <textarea rows={8} value={editingContent} onChange={e => setEditingContent(e.target.value)} placeholder="输入该平台的定制文案..." className="w-full px-3 py-2.5 bg-surface-subtle border border-strong rounded-lg text-xs text-primary leading-relaxed" />
                    </div>
                  )}

                  {currentVariant && (
                    <div className="space-y-3 pt-3 border-t border-subtle">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-primary flex items-center space-x-1.5"><ImageIcon className="w-4 h-4 text-secondary" /><span>媒体素材 (Covers & Video)</span></span>
                        <button onClick={() => fileInputRef.current?.click()} disabled={isUploadingMedia} className="px-2.5 py-1 btn-secondary font-medium">
                          <Upload className="w-3.5 h-3.5" /><span>{isUploadingMedia ? '正在落盘校验...' : '上传真实素材 (图片/视频)'}</span>
                        </button>
                      </div>

                      {(currentVariant.format === 'video' || currentVariant.videoUrl) && (
                        <div className="p-3 bg-surface-subtle rounded-xl border border-subtle space-y-2">
                          <div className="flex items-center justify-between text-xs font-medium text-secondary">
                            <span className="flex items-center space-x-1.5"><Video className="w-4 h-4 text-secondary" /><span>关联视频原片: {currentVariant.videoName || '尚未上传视频'}</span></span>
                            {currentVariant.videoUrl && <span className="text-[11px] text-success tabular-nums">已校验通过</span>}
                          </div>
                          {currentVariant.videoUrl ? (
                            <div className="aspect-video bg-media rounded-lg overflow-hidden border border-subtle max-h-48 flex items-center justify-center"><video src={currentVariant.videoUrl} controls className="w-full h-full object-contain" /></div>
                          ) : (
                            <div className="py-4 text-center text-xs text-muted border border-dashed border-subtle rounded-lg space-y-2">
                              <div>短视频变体需要上传真实 .mp4 / .mov 文件</div>
                              {currentProject.baseVideo && (
                                <button type="button" onClick={async () => { const bv = currentProject.baseVideo!; replaceVariant(currentProject.id, await api.updateVariant(currentProject.id, currentVariant.id, { videoUrl: bv.url, videoPath: bv.path, videoId: bv.id, videoName: bv.name })); showToast('已复用项目基础视频', 'success'); }} className="px-3 py-1 bg-surface-subtle hover:bg-surface-hover border border-subtle rounded-lg text-accent text-xs inline-flex items-center space-x-1.5">
                                  <Video className="w-3.5 h-3.5 text-secondary" /><span>复用项目基础视频 ({currentProject.baseVideo.name})</span>
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      )}

                      {selectedPlatform === 'channels' && <ChannelsCoverPanel covers={currentVariant.covers || []} channelsProfiles={channelsProfiles} onChangeProfiles={setChannelsProfiles} />}
                      <MultiCardComposerPanel project={currentProject} variant={{ ...currentVariant, ...reviewed, title: editingTitle, content: editingContent }} liveContent={editingContent} cardTexts={cardTexts} onChangeCardTexts={setCardTexts} onUpdateCovers={handleUpdateCovers} />

                      {!currentVariant.covers?.length && <div className="empty-state">暂无封面图片，点击上方「上传真实素材」或通过交接包将图片落盘</div>}
                      {currentVariant.covers?.some(c => c.needsReview) && <div className="px-3 py-2 rounded-xl bg-warning/10 border border-subtle text-xs text-warning flex items-center space-x-1.5"><AlertTriangle className="w-4 h-4 text-warning shrink-0" /><span>母稿正文已更新，请核验旧封面文字是否仍与新修订一致</span></div>}
                    </div>
                  )}

                  <div className="flex flex-wrap gap-3 items-center justify-between pt-3 border-t border-subtle">
                    <div className="text-[11px] text-muted">当前状态：<strong className="text-secondary tabular-nums">{currentVariant?.status || '未创建变体'}</strong><span className="ml-2 text-muted">快捷键 ⌘S 保存</span></div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button onClick={handleSaveVariantDraft} disabled={isSaving} className="px-3.5 py-1.5 rounded-lg bg-surface-subtle hover:bg-surface-hover text-primary text-xs font-semibold border border-strong disabled:opacity-50">{isSaving ? '正在保存...' : '保存为草稿 (Draft)'}</button>
                      {currentVariant && currentVariant.status !== 'published' && (
                        <button onClick={() => saveVariant('ready')} disabled={isSaving} className="px-4 py-1.5 btn-primary disabled:opacity-50">
                          <CheckSquare className="w-3.5 h-3.5" /><span>标记为已就绪 (Ready)</span>
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            </>
          ) : (
            <div className="panel p-12 text-center text-muted text-xs">请从左侧选择一个内容项目，或点击右上角新建项目</div>
          )}
        </div>
      </div>

      <ProjectModals
        selectedPlatform={selectedPlatform} currentProject={currentProject}
        isAddingVariantFormat={isAddingVariantFormat} onCloseVariantFormat={() => setIsAddingVariantFormat(false)} onAddNewFormatVariant={handleAddNewFormatVariant}
        isCreatingProject={newProj.open} newProjectTitle={newProj.title} newProjectMaster={newProj.master}
        onChangeNewProjectTitle={t => setNewProj(p => ({ ...p, title: t }))} onChangeNewProjectMaster={m => setNewProj(p => ({ ...p, master: m }))}
        onCloseCreateProject={() => setNewProj(p => ({ ...p, open: false }))} onCreateProject={handleCreateProject}
        isAddingRevision={revModal.open} revisionNote={revModal.note} revisionContent={revModal.content}
        onChangeRevisionNote={n => setRevModal(r => ({ ...r, note: n }))} onChangeRevisionContent={c => setRevModal(r => ({ ...r, content: c }))}
        onCloseAddRevision={() => setRevModal(r => ({ ...r, open: false }))} onAddRevision={handleAddRevision}
        confirmingVariant={confirmingVariant} publishUrl={publishUrl} onChangePublishUrl={setPublishUrl}
        onCloseConfirmPublish={() => setConfirmingVariant(null)} onConfirmPublish={handleConfirmPublish}
      />
    </div>
  );
};
