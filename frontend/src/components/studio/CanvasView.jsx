import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import {
  Sparkles, Zap, Music, ArrowLeft, Edit3, Upload, Layers,
  ChevronLeft, ChevronRight, X, User, FileText, Download, Maximize2,
  Copy, Trash2, Share2, Book, LayoutGrid, Link2, Grid, List, Mic, Palette, Film,
  RefreshCw, Loader2, Check
} from 'lucide-react';
import { UsersIcon, Twitter, Instagram, VideoIcon, ImageIcon } from 'lucide-react';
import { BACKEND_URL } from '../../constants';
import { BEAT_GENERATION_ENDPOINT, beatGenerationRequest } from '../../utils/beatGenerationRequest.mjs';
import { auth } from '../../firebase';
import { accountRequestHeaders } from '../../utils/accountStorage.mjs';
import { restoreProjectOutputs } from '../../utils/projectRestore.mjs';
import { projectTakes } from '../../utils/projectTakes.mjs';
import { useSongAudioMetadata } from '../../utils/useSongAudioMetadata';
import { songAudioIssue } from '../../utils/deliveryReadiness.mjs';
import ProjectTakeReview from './ProjectTakeReview';
import { vocalGenerationRequest, requestVocalGeneration, vocalTakeAsset, projectWithVocalTake } from '../../utils/vocalGeneration.mjs';

const createRequestId = (prefix) => `${prefix}-${typeof crypto?.randomUUID === 'function'
  ? crypto.randomUUID()
  : `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;

/**
 * CanvasView - Project Canvas component extracted from StudioView.jsx
 * Displays the production journey view for a selected project with asset grid/carousel,
 * pipeline stages, filter bar, detail panel, and sidebar.
 */
export default function CanvasView({
  // Core project data
  selectedProject,
  setSelectedProject,
  saveGeneratedVocal,
  onRemoveTake,
  projects: _projects,
  setProjects,
  // Preview/detail state (from parent since used by effects outside canvas)
  canvasPreviewAsset: _canvasPreviewAsset,
  setCanvasPreviewAsset: _setCanvasPreviewAsset,
  canvasAudioRef,
  // Navigation & UI
  isMobile,
  setActiveTab,
  setShowOrchestrator,
  setShowStudioSession,
  setBackingTrack,
  backingTrack,
  setSelectedAgent,
  setShowAddAgentModal,
  // External utilities
  AGENTS,
  getAgentHex,
  formatImageSrc,
  formatVideoSrc,
  formatAudioSrc,
  safeOpenPreview,
  // Constants
  PRODUCTION_STAGES,
  // Social
  socialConnections,
  // Components
  SectionErrorBoundary,
  SafeAssetWrapper: _SafeAssetWrapper,
  // Toast (for notifications)
  toast,
  // Auth & mode
  authToken,
  user: _user,
  creatorMode: _creatorMode = 'artist'
}) {
  // ═══════════════════════════════════════════════════════════════════════════════
  // CANVAS-SPECIFIC STATE
  // ═══════════════════════════════════════════════════════════════════════════════
  const [assetFilter, setAssetFilter] = useState('all');
  const [showCanvasSidebar, setShowCanvasSidebar] = useState(false);
  const [pipelineFilter, setPipelineFilter] = useState(null);
  const [editingProjectName, setEditingProjectName] = useState(false);
  const [projectNameDraft, setProjectNameDraft] = useState('');
  const [canvasCarouselIndex, setCanvasCarouselIndex] = useState(0);
  const [viewMode, setViewMode] = useState('carousel'); // 'carousel' | 'grid'
  const [regeneratingAssetId, setRegeneratingAssetId] = useState(null);
  const [pendingVocalSave, setPendingVocalSave] = useState(null);
  const regenerationInFlightRef = useRef(false);
  const canvasGenerationEpochRef = useRef(0);
  useEffect(() => {
    canvasGenerationEpochRef.current += 1;
    setPendingVocalSave(null);
    return () => { canvasGenerationEpochRef.current += 1; };
  }, [selectedProject?.id]);
  const [editingAssetId, setEditingAssetId] = useState(null);
  const [editDraft, setEditDraft] = useState('');
  const carouselTouchStartX = useRef(null);
  const thumbnailStripRef = useRef(null);

  // ═══════════════════════════════════════════════════════════════════════════════
  // CANVAS COMPUTED VALUES
  // ═══════════════════════════════════════════════════════════════════════════════
  
  // Normalize assets: resolve legacy `asset.url` field into proper videoUrl/imageUrl 
  // and `asset.name` into `asset.title` for backward compat with old project data
  const normalizeAsset = (a) => {
    if (!a || typeof a !== 'object') return a;
    const normalized = { ...a };
    // Resolve .name → .title
    if (!normalized.title && normalized.name) normalized.title = normalized.name;
    // Resolve generic .url → typed field based on asset type
    if (normalized.url && !normalized.videoUrl && !normalized.imageUrl && !normalized.audioUrl) {
      const t = (normalized.type || '').toLowerCase();
      if (t === 'video') normalized.videoUrl = normalized.url;
      else if (t === 'image' || t === 'visual') normalized.imageUrl = normalized.url;
      else if (t === 'audio' || t === 'vocal') normalized.audioUrl = normalized.url;
    }
    return normalized;
  };

  const filteredCanvasAssets = useMemo(() => {
    const safeAssets = Array.isArray(selectedProject?.assets) ? selectedProject.assets.filter(Boolean).map(normalizeAsset) : [];
    let filtered = safeAssets;
    if (pipelineFilter) {
      const stage = PRODUCTION_STAGES.find(s => s.key === pipelineFilter);
      if (stage && stage.assetTypes.length > 0) {
        filtered = filtered.filter(a => stage.assetTypes.includes((a.type || '').toLowerCase()));
      }
    }
    if (assetFilter !== 'all' && !pipelineFilter) {
      const filterMap = { audio: ['audio'], vocal: ['vocal'], visual: ['image', 'visual'], video: ['video'], text: ['text', 'lyrics', 'script'], pro: ['pro'] };
      const allowed = filterMap[assetFilter] || [];
      filtered = filtered.filter(a => allowed.includes((a.type || '').toLowerCase()));
    }
    return filtered;
  }, [selectedProject?.assets, assetFilter, pipelineFilter, PRODUCTION_STAGES]);

  const pipelineStatus = useMemo(() => {
    const safeAssets = Array.isArray(selectedProject?.assets) ? selectedProject.assets.filter(Boolean) : [];
    return PRODUCTION_STAGES.map(stage => {
      if (stage.key === 'idea') return { ...stage, status: 'complete', count: 1 };
      const matching = safeAssets.filter(a => stage.assetTypes.includes((a.type || '').toLowerCase()));
      return { ...stage, status: matching.length > 0 ? 'complete' : 'empty', count: matching.length };
    });
  }, [selectedProject?.assets, PRODUCTION_STAGES]);

  const takes = useMemo(() => projectTakes(selectedProject), [selectedProject]);
  const currentMaster = takes.find(take => take.id === 'current')?.master;
  const masterMetadata = useSongAudioMetadata(currentMaster);
  const projectStatus = currentMaster && !masterMetadata ? 'Checking saved audio'
    : currentMaster && !songAudioIssue(masterMetadata) ? 'Ready to listen'
      : takes.length ? 'Needs review' : 'Draft';

  // A musician does not think in seven disconnected tools. Keep the detailed
  // asset taxonomy below, but organize the workspace around the four creative
  // decisions that move a song toward release.
  const musicianJourney = useMemo(() => {
    const stageByKey = new Map(pipelineStatus.map(stage => [stage.key, stage]));
    return [
      { key: 'brief', label: 'Brief', helper: 'Idea & lyrics', stages: ['idea', 'lyrics'], color: 'var(--studio-accent)', icon: FileText },
      { key: 'sound', label: 'Sound', helper: 'Beat & vocals', stages: ['beat', 'vocals'], color: 'var(--studio-sage)', icon: Music },
      { key: 'look', label: 'Look', helper: 'Artwork & video', stages: ['artwork', 'video'], color: 'var(--studio-accent)', icon: ImageIcon },
      { key: 'release', label: 'Release', helper: 'Master & share', stages: ['master'], color: 'var(--studio-warning)', icon: Share2 }
    ].map(step => {
      const completedStages = step.stages.filter(key => stageByKey.get(key)?.status === 'complete');
      const assetCount = step.stages.reduce((total, key) => total + (stageByKey.get(key)?.count || 0), 0);
      return { ...step, complete: completedStages.length === step.stages.length, assetCount };
    });
  }, [pipelineStatus]);

  const focusJourneyStep = useCallback((step) => {
    const firstAssetStage = step.stages.find(key => {
      const stage = PRODUCTION_STAGES.find(item => item.key === key);
      return stage?.assetTypes?.length;
    });
    setPipelineFilter(firstAssetStage || null);
    setAssetFilter('all');
  }, [PRODUCTION_STAGES]);

  // ═══════════════════════════════════════════════════════════════════════════════
  // EFFECTS
  // ═══════════════════════════════════════════════════════════════════════════════
  // Reset carousel when filter changes
  useEffect(() => { setCanvasCarouselIndex(0); }, [assetFilter, pipelineFilter]);

  // Clamp carousel index when filtered list shrinks
  useEffect(() => {
    if (canvasCarouselIndex >= filteredCanvasAssets.length && filteredCanvasAssets.length > 0) {
      setCanvasCarouselIndex(filteredCanvasAssets.length - 1);
    }
  }, [filteredCanvasAssets.length, canvasCarouselIndex]);

  // Keyboard navigation (left/right arrows)
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (viewMode !== 'carousel') return;
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
      if (e.key === 'ArrowLeft' && canvasCarouselIndex > 0) {
        e.preventDefault();
        setCanvasCarouselIndex(i => i - 1);
      } else if (e.key === 'ArrowRight' && canvasCarouselIndex < filteredCanvasAssets.length - 1) {
        e.preventDefault();
        setCanvasCarouselIndex(i => i + 1);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [viewMode, canvasCarouselIndex, filteredCanvasAssets.length]);

  // Auto-scroll active thumbnail into view
  useEffect(() => {
    if (thumbnailStripRef.current && viewMode === 'carousel') {
      const el = thumbnailStripRef.current.children[canvasCarouselIndex];
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
    }
  }, [canvasCarouselIndex, viewMode]);

  // ═══════════════════════════════════════════════════════════════════════════════
  // HANDLERS
  // ═══════════════════════════════════════════════════════════════════════════════
  const handleCarouselTouchStart = (e) => { carouselTouchStartX.current = e.touches[0].clientX; };
  const handleCarouselTouchEnd = (e) => {
    if (carouselTouchStartX.current === null) return;
    const diff = carouselTouchStartX.current - e.changedTouches[0].clientX;
    if (Math.abs(diff) > 40) {
      if (diff > 0 && canvasCarouselIndex < filteredCanvasAssets.length - 1) setCanvasCarouselIndex(i => i + 1);
      else if (diff < 0 && canvasCarouselIndex > 0) setCanvasCarouselIndex(i => i - 1);
    }
    carouselTouchStartX.current = null;
  };

  // Get a type icon for an asset
  const getAssetTypeIcon = useCallback((asset) => {
    const t = (asset?.type || '').toLowerCase();
    if (t === 'video') return VideoIcon;
    if (t === 'image' || t === 'visual') return ImageIcon;
    if (t === 'vocal' || t === 'synthesis') return Mic;
    if (t === 'audio') return Music;
    if (t === 'text' || t === 'lyrics' || t === 'script') return FileText;
    return Layers;
  }, []);

  // Helper to update project and persist
  const updateProjectAssets = useCallback((newAssets) => {
    const updated = { ...selectedProject, assets: newAssets, updatedAt: new Date().toISOString() };
    setSelectedProject(updated);
    setProjects(prev => Array.isArray(prev) ? prev.map(p => p?.id === updated.id ? updated : p) : [updated]);
  }, [selectedProject, setSelectedProject, setProjects]);

  // Get auth headers for API calls
  const getHeaders = useCallback(async () => {
    const headers = { 'Content-Type': 'application/json' };
    if (authToken) {
      headers['Authorization'] = `Bearer ${authToken}`;
    }
    return headers;
  }, [authToken]);

  // ── INLINE REGENERATION ──
  const handleRegenerateAsset = useCallback(async (asset) => {
    if (regenerationInFlightRef.current) return;
    const assetType = (asset.type || '').toLowerCase();
    if (pendingVocalSave?.project.id === selectedProject?.id && ['vocal', 'synthesis'].includes(assetType)) {
      toast.error('Retry saving the vocal already created before generating another.');
      return;
    }
    regenerationInFlightRef.current = true;
    const generationEpoch = canvasGenerationEpochRef.current;
    setRegeneratingAssetId(asset.id);

    try {
      const headers = await getHeaders();
      const projectName = selectedProject?.name || 'Untitled';
      const regenerationId = createRequestId('canvas-regeneration');

      if (['text', 'lyrics', 'script'].includes(assetType)) {
        // Text regeneration via /api/generate
        const response = await fetch(`${BACKEND_URL}/api/generate`, {
          method: 'POST',
          headers: { ...headers, 'Idempotency-Key': `${regenerationId}-text` },
          body: JSON.stringify({
            prompt: `Create fresh ${assetType} content for: "${projectName}"`,
            systemInstruction: `You are ${asset.agent || 'a professional songwriter'}. Create NEW and DIFFERENT ${assetType} for a project called "${projectName}". Be creative and fresh. Write ONLY the creative content with clear section labels. No intro fluff.`,
            model: 'gemini-2.5-flash'
          })
        });
        if (!response.ok) throw new Error(`Server error ${response.status}`);
        const data = await response.json();
        if (!data.output) throw new Error('No output returned');

        // Create new versioned asset
        const versionCount = (selectedProject.assets || []).filter(a => (a.type || '').toLowerCase() === assetType).length;
        const newAsset = {
          ...asset,
          id: `${assetType}-${Date.now()}`,
          content: data.output,
          snippet: data.output.substring(0, 200),
          title: `${asset.title?.replace(/ \(Take \d+\)/, '') || assetType} (Take ${versionCount + 1})`,
          version: versionCount + 1,
          date: 'Just now',
          createdAt: new Date().toISOString()
        };
        updateProjectAssets([newAsset, ...(selectedProject.assets || [])]);
        toast.success(`${assetType} regenerated — new version created!`);

      } else if (assetType === 'audio') {
        // Beat regeneration
        const response = await fetch(`${BACKEND_URL}/api/generate`, {
          method: 'POST',
          headers: { ...headers, 'Idempotency-Key': `${regenerationId}-brief` },
          body: JSON.stringify({
            prompt: `Create a fresh beat/instrumental concept for: "${projectName}"`,
            systemInstruction: `You are ${asset.agent || 'Beat Lab'}. Describe a NEW and DIFFERENT beat/instrumental (${asset.settings?.duration || 90} seconds) with BPM: ${asset.settings?.bpm || asset.bpm || 120}. Focus on mood, instrumentation, and energy. Keep it under 80 words for an AI music generator.`,
            model: 'gemini-2.5-flash',
            agentId: 'beat-arch',
            isBrainPhase: true,
          })
        });
        if (!response.ok) throw new Error(`Server error ${response.status}`);
        const data = await response.json();
        if (!data.output) throw new Error('No description returned');

        // Generate actual audio from description
        toast.loading('Generating new beat...', { id: 'regen-audio' });
        const audioResponse = await fetch(`${BACKEND_URL}${BEAT_GENERATION_ENDPOINT}`, {
          method: 'POST',
          headers: { ...headers, 'Idempotency-Key': `${regenerationId}-audio` },
          body: JSON.stringify(beatGenerationRequest({
            prompt: data.output,
            durationSeconds: asset.settings?.duration || 90,
            bpm: asset.settings?.bpm || asset.bpm || 120,
            genre: asset.settings?.genre || asset.genre || 'hip-hop',
            mood: asset.settings?.mood || asset.mood || 'creative',
            outputFormat: 'music',
          }))
        });
        if (!audioResponse.ok) {
          const errorPayload = await audioResponse.json().catch(() => ({}));
          throw new Error(errorPayload.details || errorPayload.error || `Audio generation failed (${audioResponse.status})`);
        }
        const audioData = await audioResponse.json();
        toast.dismiss('regen-audio');
        const generatedAudioUrl = audioData.audioUrl || audioData.url;
        if (!generatedAudioUrl) throw new Error('The premium provider completed without returning playable audio. Your credits were refunded.');

        const versionCount = (selectedProject.assets || []).filter(a => (a.type || '').toLowerCase() === 'audio').length;
        const newAsset = {
          ...asset,
          id: `audio-${Date.now()}`,
          audioUrl: generatedAudioUrl,
          storagePath: audioData.storagePath || audioData.audioStoragePath || null,
          provider: audioData.provider || audioData.source || null,
          content: data.output,
          title: `${asset.title?.replace(/ \(Take \d+\)/, '') || 'Beat'} (Take ${versionCount + 1})`,
          version: versionCount + 1,
          date: 'Just now',
          createdAt: new Date().toISOString()
        };
        updateProjectAssets([newAsset, ...(selectedProject.assets || [])]);
        toast.success('New beat version created!');

      } else if (assetType === 'image' || assetType === 'visual') {
        // Image regeneration
        toast.loading('Generating new artwork...', { id: 'regen-image' });
        const response = await fetch(`${BACKEND_URL}/api/generate-image`, {
          method: 'POST',
          headers: { ...headers, 'Idempotency-Key': `${regenerationId}-image` },
          body: JSON.stringify({
            prompt: `Create stunning album artwork for "${projectName}". Style: modern, high-quality, Billboard-standard cover art.`,
          })
        });
        if (!response.ok) throw new Error(`Image generation failed (${response.status})`);
        const data = await response.json();
        toast.dismiss('regen-image');
        const generatedImageUrl = data.imageUrl || data.url || (typeof data.output === 'string' ? data.output : null);
        if (!generatedImageUrl) throw new Error('The image provider completed without returning a usable image.');

        const versionCount = (selectedProject.assets || []).filter(a => ['image', 'visual'].includes((a.type || '').toLowerCase())).length;
        const newAsset = {
          ...asset,
          id: `image-${Date.now()}`,
          imageUrl: generatedImageUrl,
          storagePath: data.storagePath || data.imageStoragePath || null,
          provider: data.provider || data.source || null,
          title: `${asset.title?.replace(/ \(Take \d+\)/, '') || 'Artwork'} (Take ${versionCount + 1})`,
          version: versionCount + 1,
          date: 'Just now',
          createdAt: new Date().toISOString()
        };
        updateProjectAssets([newAsset, ...(selectedProject.assets || [])]);
        toast.success('New artwork version created!');

      } else if (assetType === 'vocal' || assetType === 'synthesis') {
        const lyricsAsset = (selectedProject.assets || []).find(a => ['text', 'lyrics', 'script'].includes((a.type || '').toLowerCase()));
        const { media } = restoreProjectOutputs(selectedProject);
        const settings = { ...selectedProject.settings, ...selectedProject.songSession, ...asset.settings };
        const shortVoiceSong = settings.shortVoiceSong === true ||
          (settings.isPersonalVoice === true && settings.outputFormat === 'music' && Boolean(settings.personalReferenceId)
            && !settings.preferredProvider && !settings.speakerUrl);
        const request = vocalGenerationRequest({
          ...settings, prompt: asset.content || lyricsAsset?.content || '',
          style: settings.voiceStyle || settings.style || 'rapper',
          voiceSource: settings.voiceSource,
          duration: settings.duration || selectedProject.settings?.duration || 120,
          shortVoiceSong, backingTrackUrl: shortVoiceSong ? null : media.audio || null,
          isPersonalVoice: settings.isPersonalVoice === true || settings.voiceSource === 'personal' || settings.style === 'cloned',
        });
        const ownerUid = auth.currentUser?.uid;
        const vocalHeaders = await accountRequestHeaders(auth, ownerUid);
        toast.loading('Creating a new vocal performance…', { id: 'regen-vocal' });
        const data = await requestVocalGeneration(BACKEND_URL, {
          request, headers: { ...vocalHeaders, 'Idempotency-Key': `${regenerationId}-vocal` },
        });
        if (auth.currentUser?.uid !== ownerUid || canvasGenerationEpochRef.current !== generationEpoch) return;
        if (data.isDurable === false) throw new Error('The new vocal could not be stored. The saved project still has your original audio.');
        const versionCount = (selectedProject.assets || []).filter(a => ['vocal', 'synthesis'].includes((a.type || '').toLowerCase())).length;
        const newAsset = vocalTakeAsset(data, {
          id: `vocal-${crypto.randomUUID()}`, content: request.prompt, settings: { ...settings, ...request, shortVoiceSong },
          title: `${asset.title?.replace(/ \(Take \d+\)/, '') || 'Vocals'} (Take ${versionCount + 1})`,
        });
        const updated = projectWithVocalTake(selectedProject, newAsset);
        setPendingVocalSave({ project: updated, audioUrl: newAsset.audioUrl });
        if (await saveGeneratedVocal(updated) !== true) throw new Error('The vocal save did not finish. Keep the canvas open to recover the take.');
        if (auth.currentUser?.uid !== ownerUid || canvasGenerationEpochRef.current !== generationEpoch) return;
        setPendingVocalSave(null);
        toast.dismiss('regen-vocal');
        toast.success(data.instrumentalUrl && data.mixedAudioUrl ? 'New vocal, accompaniment, and master saved.' : 'New vocal take saved.');

      } else if (assetType === 'video') {
        // Video regeneration — use image + audio
        const imageAsset = (selectedProject.assets || []).find(a => ['image', 'visual'].includes((a.type || '').toLowerCase()));
        if (!imageAsset?.imageUrl) {
          toast.error('Need artwork to generate video. Create artwork first.');
          return;
        }

        toast.loading('Generating new video...', { id: 'regen-video' });
        const response = await fetch(`${BACKEND_URL}/api/generate-video`, {
          method: 'POST',
          headers: { ...headers, 'Idempotency-Key': `${regenerationId}-video` },
          body: JSON.stringify({
            imageUrl: imageAsset.imageUrl,
            prompt: `Create a cinematic music video for "${projectName}". Animate the artwork with smooth camera movements and visual effects.`
          })
        });
        if (!response.ok) throw new Error(`Video generation failed (${response.status})`);
        let videoData = await response.json();

        // Poll for async video operations
        if (videoData.status === 'processing' && videoData.operationId) {
          toast.loading('Video rendering... (~2 min)', { id: 'regen-video' });
          for (let i = 0; i < 60; i++) {
            await new Promise(r => setTimeout(r, 5000));
            try {
              const statusRes = await fetch(`${BACKEND_URL}/api/video-status/${videoData.operationId}`, { headers });
              if (!statusRes.ok) continue;
              const statusData = await statusRes.json();
              if (statusData.status === 'completed') { videoData = statusData; break; }
              if (statusData.status === 'failed') throw new Error(statusData.error || 'Video rendering failed');
              toast.loading(`Video rendering... ${Math.round(((i + 1) / 60) * 100)}%`, { id: 'regen-video' });
            } catch (pollErr) {
              if (pollErr.message?.includes('failed')) throw pollErr;
            }
          }
        }
        toast.dismiss('regen-video');
        const finalVideoUrl = videoData.videoUrl || videoData.output || videoData.video;
        if (!finalVideoUrl) throw new Error('Video generation produced no output');

        const versionCount = (selectedProject.assets || []).filter(a => (a.type || '').toLowerCase() === 'video').length;
        const newAsset = {
          ...asset,
          id: `video-${Date.now()}`,
          videoUrl: finalVideoUrl,
          title: `${asset.title?.replace(/ \(Take \d+\)/, '') || 'Video'} (Take ${versionCount + 1})`,
          version: versionCount + 1,
          date: 'Just now',
          createdAt: new Date().toISOString()
        };
        updateProjectAssets([newAsset, ...(selectedProject.assets || [])]);
        toast.success('New video version created!');

      } else {
        toast('Use the Orchestrator for this asset type', { icon: 'ℹ️' });
      }
    } catch (err) {
      console.error('[Canvas Regenerate]', err);
      toast.error(`Regeneration failed: ${err.message}`);
      toast.dismiss('regen-audio');
      toast.dismiss('regen-image');
      toast.dismiss('regen-vocal');
      toast.dismiss('regen-video');
    } finally {
      regenerationInFlightRef.current = false;
      setRegeneratingAssetId(null);
    }
  }, [selectedProject, getHeaders, updateProjectAssets, toast, saveGeneratedVocal, pendingVocalSave]);

  async function retryVocalSave() {
    if (regenerationInFlightRef.current || !pendingVocalSave || pendingVocalSave.project.id !== selectedProject?.id) return;
    const epoch = canvasGenerationEpochRef.current;
    regenerationInFlightRef.current = true;
    setRegeneratingAssetId('saving-vocal');
    try {
      if (await saveGeneratedVocal(pendingVocalSave.project) !== true) throw new Error('The vocal save did not finish. Try saving again.');
      if (canvasGenerationEpochRef.current === epoch) {
        setPendingVocalSave(null);
        toast.success('Vocal take saved.');
      }
    } catch (error) {
      if (canvasGenerationEpochRef.current === epoch) toast.error(error.message);
    } finally {
      regenerationInFlightRef.current = false;
      setRegeneratingAssetId(null);
    }
  }

  // ── INLINE TEXT EDIT (save in place) ──
  const handleSaveInlineEdit = useCallback((asset) => {
    if (!editDraft.trim()) return;
    const currentAssets = Array.isArray(selectedProject?.assets) ? selectedProject.assets : [];
    const updatedAssets = currentAssets.map(a =>
      a?.id === asset.id ? { ...a, content: editDraft, snippet: editDraft.substring(0, 200), updatedAt: new Date().toISOString() } : a
    );
    updateProjectAssets(updatedAssets);
    setEditingAssetId(null);
    setEditDraft('');
    toast.success('Content updated');
  }, [editDraft, selectedProject, updateProjectAssets, toast]);

  // ═══════════════════════════════════════════════════════════════════════════════
  // LOADING STATE
  // ═══════════════════════════════════════════════════════════════════════════════
  if (!selectedProject) {
    return (
      <div className="studio-inline-state" role="status" aria-live="polite">
        <div className="studio-inline-state-icon"><Loader2 size={22} className="spin" /></div>
        <strong>Opening your project</strong>
        <span>Preparing the canvas and saved assets.</span>
      </div>
    );
  }

  // ═══════════════════════════════════════════════════════════════════════════════
  // MAIN RENDER
  // ═══════════════════════════════════════════════════════════════════════════════
  return (
    <SectionErrorBoundary name="Project Canvas">
    <div className="project-canvas-view animate-fadeIn" style={{ display: 'flex', flexDirection: 'column', position: 'relative', color: 'var(--studio-ink)', background: 'var(--studio-bg)' }}>

      {/* ═══════════ SECTION A: COMPACT PROJECT HEADER ═══════════ */}
      <div className="project-canvas-header" style={{
        display: isMobile ? 'grid' : 'flex', gridTemplateColumns: isMobile ? 'auto minmax(0, 1fr)' : undefined,
        alignItems: 'center', gap: '16px', padding: isMobile ? '16px' : '20px 24px',
        borderBottom: '1px solid rgba(var(--studio-ink-rgb),0.06)', background: 'rgba(var(--studio-ink-rgb),0.02)',
        flexWrap: 'wrap'
      }}>
        <button onClick={() => setActiveTab('hub')} aria-label="Back to projects" className="btn-icon-circle back-btn" style={{ flexShrink: 0 }}>
          <ArrowLeft size={20} />
        </button>

        {/* Inline-editable project name */}
        <div style={{ flex: 1, minWidth: 0 }}>
          {editingProjectName ? (
            <input
              autoFocus
              value={projectNameDraft}
              onChange={(e) => setProjectNameDraft(e.target.value)}
              onBlur={() => {
                if (projectNameDraft.trim()) {
                  const updated = { ...selectedProject, name: projectNameDraft.trim() };
                  setSelectedProject(updated);
                  setProjects(prev => Array.isArray(prev) ? prev.map(p => p?.id === updated.id ? updated : p) : []);
                }
                setEditingProjectName(false);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.target.blur();
                if (e.key === 'Escape') { setEditingProjectName(false); }
              }}
              style={{
                background: 'rgba(var(--studio-ink-rgb),0.1)', border: '1px solid var(--studio-accent)',
                borderRadius: '8px', padding: '6px 12px', color: 'var(--studio-ink)', fontSize: '1.3rem',
                fontWeight: '700', width: '100%', minWidth: 0, boxSizing: 'border-box', outline: 'none'
              }}
            />
          ) : (
            <h1
              onClick={() => { setProjectNameDraft(selectedProject.name || ''); setEditingProjectName(true); }}
              style={{
                margin: 0, fontSize: isMobile ? '1.1rem' : '1.3rem', fontWeight: '700', cursor: 'pointer',
                whiteSpace: isMobile ? 'normal' : 'nowrap', overflow: isMobile ? 'visible' : 'hidden',
                overflowWrap: 'anywhere', textOverflow: isMobile ? undefined : 'ellipsis', lineHeight: 1.35,
                display: 'flex', alignItems: 'center', gap: '8px'
              }}
              title="Click to rename"
            >
              <span style={{ minWidth: 0 }}>{selectedProject.name || 'Untitled Project'}</span>
              <Edit3 size={14} style={{ opacity: 0.4, flexShrink: 0 }} />
            </h1>
          )}
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '4px', flexWrap: 'wrap' }}>
            <span className="badge" style={{ fontSize: '0.7rem' }}>{selectedProject.category || 'General'}</span>
            <span style={{ fontSize: '0.75rem', color: 'var(--studio-muted)' }}>{selectedProject.date || 'Just now'}</span>
            <span role="status" style={{
              fontSize: '0.7rem', padding: '2px 10px', borderRadius: '20px',
              background: projectStatus === 'Ready to listen'
                ? 'rgba(86, 105, 84, 0.2)'
                : 'rgba(163, 66, 41, 0.15)',
              color: projectStatus === 'Ready to listen' ? 'var(--studio-sage)' : 'var(--studio-accent)',
              fontWeight: '600'
            }}>
              {projectStatus}
            </span>
          </div>
        </div>

        {/* Right actions */}
        <div className="project-canvas-header-actions" style={{
          display: 'flex', gap: '10px', alignItems: 'center', flexShrink: 0, flexWrap: 'wrap',
          gridColumn: isMobile ? '1 / -1' : undefined, minWidth: 0, width: isMobile ? '100%' : undefined
        }}>
          <button
            onClick={() => setShowCanvasSidebar(true)}
            className="btn-icon-circle glass"
            title="Project Details"
            style={{ background: showCanvasSidebar ? 'rgba(163, 66, 41,0.3)' : undefined }}
          >
            <Layers size={18} />
          </button>
          <button
            className="btn-pill glass"
            onClick={() => setShowStudioSession(true)}
            style={{ fontSize: '0.8rem', flex: isMobile ? '1 1 auto' : undefined }}
            title="Open multi-track session mixer"
          >
            <LayoutGrid size={14} /> {isMobile ? 'Mix' : 'Session Mixer'}
          </button>
          <button
            className="btn-pill glass"
            onClick={() => setShowOrchestrator(true)}
            style={{ fontSize: '0.8rem', flex: isMobile ? '1 1 auto' : undefined }}
          >
            <Sparkles size={14} /> Creation tools
          </button>
        </div>
      </div>

      {/* ═══════════ SECTION B: PRODUCTION JOURNEY PIPELINE ═══════════ */}
      <section style={{
        padding: isMobile ? '14px 12px' : '18px 24px',
        borderBottom: '1px solid rgba(var(--studio-ink-rgb),0.06)',
        background: 'linear-gradient(90deg, rgba(163, 66, 41,0.07), rgba(86, 105, 84,0.035))'
      }}>
        <div style={{
          display: 'flex', alignItems: isMobile ? 'stretch' : 'center', justifyContent: 'space-between',
          gap: '14px', flexDirection: isMobile ? 'column' : 'row', marginBottom: '12px'
        }}>
          <div>
            <div style={{ color: 'var(--studio-muted)', fontSize: '0.68rem', fontWeight: 800, letterSpacing: '0.12em', textTransform: 'uppercase' }}>Your next move</div>
            <div style={{ color: 'var(--studio-ink)', fontSize: isMobile ? '1rem' : '1.12rem', fontWeight: 750, marginTop: '3px' }}>
              {takes.length ? 'Review your saved audio' : 'Start with the song brief'}
            </div>
            <div style={{ color: 'var(--studio-muted)', fontSize: '0.78rem', marginTop: '3px' }}>{takes.length ? 'Listen to the current master or compare earlier takes.' : 'Describe the sound and choose how to create the vocal.'}</div>
          </div>
          <button className="btn-pill primary" onClick={() => {
            if (!takes.length) { setShowOrchestrator(true); return; }
            const heading = document.getElementById('project-take-heading');
            heading?.focus();
            heading?.scrollIntoView({ block: 'nearest' });
          }} style={{ alignSelf: isMobile ? 'flex-start' : 'center', whiteSpace: 'nowrap' }}>
            <Sparkles size={14} /> {takes.length ? 'Listen to takes' : 'Open song brief'}
          </button>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: `repeat(${isMobile ? 2 : 4}, minmax(0, 1fr))`, gap: '8px' }}>
          {musicianJourney.map((step) => {
            const StepIcon = step.icon;
            const isFocused = step.stages.includes(pipelineFilter);
            return (
              <button
                key={step.key}
                onClick={() => focusJourneyStep(step)}
                aria-pressed={isFocused}
                style={{
                  textAlign: 'left', padding: isMobile ? '10px' : '12px', borderRadius: '12px', cursor: 'pointer',
                  border: `1px solid ${isFocused ? step.color : step.complete ? `color-mix(in srgb, ${step.color} 40%, transparent)` : 'rgba(var(--studio-ink-rgb),0.09)'}`,
                  background: isFocused ? `color-mix(in srgb, ${step.color} 13%, transparent)` : step.complete ? `color-mix(in srgb, ${step.color} 7%, transparent)` : 'rgba(32,39,36,0.025)',
                  color: 'var(--studio-ink)', minHeight: isMobile ? '74px' : '82px', transition: 'all 0.18s ease'
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                  <StepIcon size={16} style={{ color: step.color }} />
                  <span style={{ color: step.complete ? 'var(--studio-sage)' : 'var(--studio-muted)', fontSize: '0.67rem', fontWeight: 700 }}>
                    {step.assetCount ? `${step.assetCount} saved` : 'No assets'}
                  </span>
                </div>
                <div style={{ fontWeight: 750, fontSize: '0.87rem', marginTop: '10px' }}>{step.label}</div>
                <div style={{ color: 'var(--studio-muted)', fontSize: '0.68rem', marginTop: '2px' }}>{step.helper}</div>
              </button>
            );
          })}
        </div>
        {pipelineFilter && (
          <button onClick={() => setPipelineFilter(null)} style={{ marginTop: '10px', background: 'none', border: 0, padding: 0, color: 'var(--studio-muted)', fontSize: '0.72rem', cursor: 'pointer' }}>
            Viewing one stage — show every asset
          </button>
        )}
      </section>
      <ProjectTakeReview key={selectedProject.id} takes={takes} onMix={() => setShowStudioSession(true)} onRemoveTake={onRemoveTake} />
      {pendingVocalSave?.project.id === selectedProject.id && (
        <section aria-label="Unsaved vocal" style={{ padding: '12px 16px' }}>
          <p role="status">{regeneratingAssetId ? 'Saving your vocal take…' : 'This vocal take still needs to be saved.'}</p>
          <audio controls preload="metadata" src={pendingVocalSave.audioUrl} aria-label="Play unsaved vocal" style={{ display: 'block', maxWidth: '100%', marginBottom: 8 }} />
          <button className="btn-pill glass" type="button" disabled={Boolean(regeneratingAssetId)} onClick={retryVocalSave}>Retry saving vocal</button>
        </section>
      )}

      {/* Retained only for explicitly flagged legacy projects while their saved
          production-stage metadata is migrated to the musician-first journey. */}
      {selectedProject?.legacyPipeline === true && (
      <div style={{
        padding: isMobile ? '16px 12px' : '20px 24px',
        overflowX: 'auto', overflowY: 'hidden',
        borderBottom: '1px solid rgba(var(--studio-ink-rgb),0.06)',
        background: 'var(--studio-surface-alt)',
        WebkitOverflowScrolling: 'touch'
      }}>
        <div style={{
          display: 'flex', alignItems: 'center', gap: '0',
          minWidth: 'max-content', justifyContent: isMobile ? 'flex-start' : 'center'
        }}>
          {pipelineStatus.map((stage, idx) => {
            const StageIcon = stage.icon;
            const isActive = pipelineFilter === stage.key;
            const isComplete = stage.status === 'complete';
            return (
              <React.Fragment key={stage.key}>
                {idx > 0 && (
                  <div style={{
                    width: isMobile ? '24px' : '48px', height: '2px',
                    background: pipelineStatus[idx - 1].status === 'complete' && isComplete
                      ? `linear-gradient(90deg, ${pipelineStatus[idx - 1].color}, ${stage.color})`
                      : 'rgba(var(--studio-ink-rgb),0.1)',
                    transition: 'background 0.4s ease',
                    flexShrink: 0
                  }} />
                )}
                <button
                  onClick={() => setPipelineFilter(isActive ? null : stage.key)}
                  title={`${stage.label}${stage.count ? ` (${stage.count})` : ''}`}
                  style={{
                    display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '6px',
                    background: 'none', border: 'none', cursor: 'pointer', padding: '4px 8px',
                    position: 'relative', flexShrink: 0, transition: 'transform 0.2s ease',
                    transform: isActive ? 'scale(1.1)' : 'scale(1)'
                  }}
                >
                  <div style={{
                    width: isMobile ? '36px' : '44px', height: isMobile ? '36px' : '44px',
                    borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center',
                    background: isComplete
                      ? `rgba(${stage.colorRgb}, 0.2)`
                      : 'rgba(var(--studio-ink-rgb),0.05)',
                    border: isActive
                      ? `2px solid ${stage.color}`
                      : isComplete
                        ? `1.5px solid rgba(${stage.colorRgb}, 0.5)`
                        : '1.5px solid rgba(var(--studio-ink-rgb),0.1)',
                    boxShadow: isComplete ? 'var(--studio-shadow)' : 'none',
                    transition: 'all 0.3s ease'
                  }}>
                    <StageIcon size={isMobile ? 16 : 20} style={{ color: isComplete ? stage.color : 'rgba(var(--studio-ink-rgb),0.3)' }} />
                  </div>
                  <span style={{
                    fontSize: '0.6rem', fontWeight: '700', letterSpacing: '0.05em',
                    color: isActive ? stage.color : isComplete ? 'rgba(var(--studio-ink-rgb),0.7)' : 'rgba(var(--studio-ink-rgb),0.3)',
                    transition: 'color 0.3s ease'
                  }}>
                    {stage.label}
                  </span>
                  {stage.count > 0 && stage.key !== 'idea' && (
                    <span style={{
                      position: 'absolute', top: '-4px', right: '-2px',
                      background: stage.color, color: 'var(--studio-on-accent)', fontSize: '0.55rem',
                      fontWeight: '700', width: '16px', height: '16px', borderRadius: '50%',
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                      boxShadow: `0 0 8px rgba(${stage.colorRgb}, 0.5)`
                    }}>
                      {stage.count}
                    </span>
                  )}
                </button>
              </React.Fragment>
            );
          })}
        </div>
        {pipelineFilter && (
          <div style={{ textAlign: 'center', marginTop: '8px' }}>
            <button
              onClick={() => setPipelineFilter(null)}
              style={{
                background: 'none', border: 'none', color: 'var(--studio-muted)',
                fontSize: '0.75rem', cursor: 'pointer', textDecoration: 'underline'
              }}
            >
              Clear filter — show all
            </button>
          </div>
        )}
      </div>

      )}

      {/* ═══════════ SECTION C: FULL-VIEW CAROUSEL ═══════════ */}
      <div style={{
        display: 'flex', flexDirection: 'column', flex: 1, minHeight: isMobile ? 'auto' : '320px',
        position: 'relative', overflow: 'hidden'
      }}>

        {/* Filter Tabs + Actions Bar */}
        <div style={{
          display: 'flex', alignItems: 'center', gap: '8px',
          padding: isMobile ? '10px 12px' : '14px 24px',
          overflowX: 'auto', borderBottom: '1px solid rgba(var(--studio-ink-rgb),0.05)',
          background: 'rgba(var(--studio-ink-rgb),0.02)',
          flexWrap: isMobile ? 'wrap' : 'nowrap'
        }}>
          {[
            { key: 'all', label: 'ALL' },
              { key: 'audio', label: 'Audio' },
              { key: 'vocal', label: 'Vocals' },
              { key: 'visual', label: 'Visual' },
              { key: 'video', label: 'Video' },
              { key: 'text', label: 'Text' }
            ].map(tab => (
              <button
                key={tab.key}
                onClick={() => { setAssetFilter(tab.key); setPipelineFilter(null); }}
                style={{
                  padding: isMobile ? '6px 12px' : '6px 16px', borderRadius: '20px', fontSize: '0.78rem',
                  fontWeight: assetFilter === tab.key && !pipelineFilter ? '600' : '500',
                  background: assetFilter === tab.key && !pipelineFilter
                    ? 'rgba(163, 66, 41, 0.2)' : 'rgba(var(--studio-ink-rgb),0.05)',
                  color: assetFilter === tab.key && !pipelineFilter
                    ? 'var(--studio-accent)' : 'var(--studio-muted)',
                  border: 'none', cursor: 'pointer', whiteSpace: 'nowrap',
                  transition: 'all 0.2s ease',
                  minHeight: '36px'
                }}
              >
                {tab.label}
              </button>
            ))}
            <div style={{ marginLeft: isMobile ? '0' : 'auto', display: 'flex', gap: '8px', flexShrink: 0, width: isMobile ? '100%' : 'auto', marginTop: isMobile ? '4px' : '0' }}>
              <button
                className="btn-pill"
                onClick={() => setShowOrchestrator(true)}
                style={{ fontSize: '0.78rem', padding: '6px 14px' }}
              >
                <Sparkles size={13} /> Generate
              </button>
              <label style={{
                padding: '6px 14px', borderRadius: '20px', fontSize: '0.78rem',
                background: 'rgba(86, 105, 84, 0.15)', color: 'var(--studio-sage)',
                cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '4px',
                fontWeight: '500'
              }}>
                <input
                  type="file"
                  accept="audio/*,image/*,video/*"
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    const file = e.target.files[0];
                    if (file) {
                      const url = URL.createObjectURL(file);
                      const type = file.type.startsWith('audio') ? 'Audio' : file.type.startsWith('video') ? 'Video' : 'Image';
                      const newAsset = {
                        id: crypto.randomUUID(),
                        title: file.name,
                        type: type,
                        agent: 'User Upload',
                        date: 'Just now',
                        color: 'agent-cyan',
                        snippet: `Uploaded ${type} file`,
                        audioUrl: file.type.startsWith('audio') ? url : null,
                        videoUrl: file.type.startsWith('video') ? url : null,
                        imageUrl: file.type.startsWith('image') ? url : null
                      };
                      const updated = { ...selectedProject, assets: [newAsset, ...(selectedProject.assets || [])] };
                      setSelectedProject(updated);
                      setProjects(prev => Array.isArray(prev) ? prev.map(p => p.id === updated.id ? updated : p) : [updated]);
                    }
                  }}
                />
                <Upload size={13} /> Upload
              </label>
              {/* View Mode Toggle */}
              <div style={{
                display: 'flex', background: 'rgba(var(--studio-ink-rgb),0.05)', borderRadius: '20px',
                border: '1px solid rgba(var(--studio-ink-rgb),0.08)', overflow: 'hidden'
              }}>
                <button
                  onClick={() => setViewMode('carousel')}
                  title="Carousel view"
                  style={{
                    padding: '6px 10px', border: 'none', cursor: 'pointer',
                    background: viewMode === 'carousel' ? 'rgba(163, 66, 41, 0.25)' : 'transparent',
                    color: viewMode === 'carousel' ? 'var(--studio-accent)' : 'var(--studio-muted)',
                    display: 'flex', alignItems: 'center', transition: 'all 0.2s'
                  }}
                >
                  <List size={15} />
                </button>
                <button
                  onClick={() => setViewMode('grid')}
                  title="Grid view"
                  style={{
                    padding: '6px 10px', border: 'none', cursor: 'pointer',
                    background: viewMode === 'grid' ? 'rgba(163, 66, 41, 0.25)' : 'transparent',
                    color: viewMode === 'grid' ? 'var(--studio-accent)' : 'var(--studio-muted)',
                    display: 'flex', alignItems: 'center', transition: 'all 0.2s'
                  }}
                >
                  <Grid size={15} />
                </button>
              </div>
            </div>
          </div>

          {/* ═══ ASSET THUMBNAIL STRIP ═══ */}
          {filteredCanvasAssets.length > 1 && viewMode === 'carousel' && (
            <div
              ref={thumbnailStripRef}
              style={{
                display: 'flex', gap: '6px', padding: isMobile ? '8px 12px' : '10px 24px',
                overflowX: 'auto', overflowY: 'hidden',
                borderBottom: '1px solid rgba(var(--studio-ink-rgb),0.05)',
                background: 'var(--studio-surface-alt)',
                scrollbarWidth: 'thin',
                msOverflowStyle: 'none'
              }}
            >
              {filteredCanvasAssets.map((asset, idx) => {
                const isActive = idx === canvasCarouselIndex;
                const TypeIcon = getAssetTypeIcon(asset);
                const aObj = (typeof AGENTS !== 'undefined' && AGENTS) ? AGENTS.find(a => a.name === asset.agent || a.id === asset.agent) : null;
                const ac = aObj ? getAgentHex(aObj) : 'var(--studio-accent)';
                return (
                  <button
                    key={asset.id || idx}
                    onClick={() => setCanvasCarouselIndex(idx)}
                    title={asset.title || `Asset ${idx + 1}`}
                    style={{
                      flexShrink: 0,
                      width: isMobile ? '52px' : '60px',
                      height: isMobile ? '52px' : '60px',
                      borderRadius: '10px',
                      border: isActive ? `2px solid ${ac}` : '2px solid transparent',
                      background: isActive ? `rgba(163, 66, 41, 0.15)` : 'rgba(var(--studio-ink-rgb),0.04)',
                      cursor: 'pointer',
                      overflow: 'hidden',
                      position: 'relative',
                      transition: 'all 0.2s ease',
                      padding: 0,
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                      boxShadow: isActive ? 'var(--studio-shadow)' : 'none',
                      opacity: isActive ? 1 : 0.7
                    }}
                  >
                    {asset.imageUrl ? (
                      <img src={formatImageSrc(asset.imageUrl)} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                    ) : asset.videoUrl ? (
                      <div style={{ width: '100%', height: '100%', background: 'rgba(163, 66, 41, 0.1)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                        <VideoIcon size={18} style={{ color: ac }} />
                      </div>
                    ) : (
                      <TypeIcon size={18} style={{ color: ac }} />
                    )}
                    {/* Asset number badge */}
                    <span style={{
                      position: 'absolute', bottom: '2px', right: '2px',
                      fontSize: '0.5rem', fontWeight: '700',
                      background: 'rgba(32,39,36,0.85)', color: 'var(--studio-inverse)',
                      borderRadius: '4px', padding: '1px 3px',
                      lineHeight: 1
                    }}>{idx + 1}</span>
                  </button>
                );
              })}
            </div>
          )}

          {/* ═══ GRID VIEW ═══ */}
          {viewMode === 'grid' ? (
            <div style={{
              flex: 1, overflowY: 'auto', padding: isMobile ? '12px' : '16px 24px',
              display: 'grid',
              gridTemplateColumns: isMobile ? 'repeat(2, 1fr)' : 'repeat(auto-fill, minmax(180px, 1fr))',
              gap: isMobile ? '10px' : '14px',
              alignContent: 'start'
            }}>
              {filteredCanvasAssets.length > 0 ? filteredCanvasAssets.map((asset, idx) => {
                const TypeIcon = getAssetTypeIcon(asset);
                const aObj = (typeof AGENTS !== 'undefined' && AGENTS) ? AGENTS.find(a => a.name === asset.agent || a.id === asset.agent) : null;
                const ac = aObj ? getAgentHex(aObj) : 'var(--studio-accent)';
                return (
                  <button
                    key={asset.id || idx}
                    onClick={() => { setCanvasCarouselIndex(idx); setViewMode('carousel'); }}
                    style={{
                      background: 'rgba(var(--studio-ink-rgb),0.04)',
                      border: '1px solid rgba(var(--studio-ink-rgb),0.08)',
                      borderRadius: '14px',
                      padding: 0,
                      cursor: 'pointer',
                      overflow: 'hidden',
                      display: 'flex', flexDirection: 'column',
                      transition: 'all 0.2s ease',
                      textAlign: 'left',
                      color: 'var(--studio-ink)'
                    }}
                    onMouseEnter={e => { e.currentTarget.style.borderColor = ac; e.currentTarget.style.transform = 'translateY(-2px)'; }}
                    onMouseLeave={e => { e.currentTarget.style.borderColor = 'rgba(var(--studio-ink-rgb),0.08)'; e.currentTarget.style.transform = 'none'; }}
                  >
                    {/* Thumbnail area */}
                    <div style={{
                      width: '100%', aspectRatio: '1', background: 'var(--studio-surface-alt)',
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                      overflow: 'hidden', position: 'relative'
                    }}>
                      {asset.imageUrl ? (
                        <img src={formatImageSrc(asset.imageUrl)} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} loading="lazy" />
                      ) : asset.videoUrl ? (
                        <video src={formatVideoSrc(asset.videoUrl)} style={{ width: '100%', height: '100%', objectFit: 'cover' }} muted preload="metadata" />
                      ) : (
                        <div style={{
                          display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '6px',
                          background: `linear-gradient(135deg, ${ac}11, ${ac}22)`,
                          width: '100%', height: '100%', justifyContent: 'center'
                        }}>
                          <TypeIcon size={28} style={{ color: ac, opacity: 0.8 }} />
                          {(asset.content || asset.snippet) && (
                            <div style={{
                              fontSize: '0.6rem', color: 'rgba(var(--studio-ink-rgb),0.5)',
                              padding: '0 8px', textAlign: 'center',
                              overflow: 'hidden', display: '-webkit-box',
                              WebkitLineClamp: 3, WebkitBoxOrient: 'vertical',
                              lineHeight: '1.3', maxHeight: '3.9em'
                            }}>
                              {(asset.content || asset.snippet).slice(0, 100)}
                            </div>
                          )}
                        </div>
                      )}
                      {/* Type badge */}
                      <span style={{
                        position: 'absolute', top: '6px', right: '6px',
                        padding: '2px 6px', borderRadius: '6px',
                        fontSize: '0.55rem', fontWeight: '700',
                        background: 'rgba(0,0,0,0.7)', color: ac,
                        textTransform: 'uppercase', letterSpacing: '0.05em'
                      }}>
                        {asset.type}
                      </span>
                    </div>
                    {/* Info bar */}
                    <div style={{ padding: '10px', borderTop: `1px solid ${ac}22` }}>
                      <div style={{
                        fontSize: '0.8rem', fontWeight: '600', color: 'var(--studio-ink)',
                        overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                        marginBottom: '3px'
                      }}>
                        {asset.title || 'Untitled'}
                      </div>
                      <div style={{
                        fontSize: '0.65rem', color: 'var(--studio-muted)',
                        display: 'flex', alignItems: 'center', gap: '4px'
                      }}>
                        <div style={{ width: 5, height: 5, borderRadius: '50%', background: ac, flexShrink: 0 }} />
                        {asset.agent || 'Unknown'}
                      </div>
                    </div>
                  </button>
                );
              }) : (
                <div style={{
                  gridColumn: '1 / -1', padding: '48px', textAlign: 'center'
                }}>
                  <Layers size={48} style={{ opacity: 0.2, marginBottom: '16px' }} />
                  <h3 style={{ color: 'var(--studio-muted)', marginBottom: '8px' }}>
                    {pipelineFilter || assetFilter !== 'all' ? 'No matching assets' : 'No generations yet'}
                  </h3>
                  <p style={{ color: 'var(--studio-muted)', opacity: 0.7, marginBottom: '24px' }}>
                    {pipelineFilter || assetFilter !== 'all'
                      ? 'Try a different filter or generate new assets.'
                      : 'Start by opening the Studio Orchestrator.'}
                  </p>
                  <button className="btn-pill primary" onClick={() => setShowOrchestrator(true)}>
                    <Sparkles size={16} /> Start Creating
                  </button>
                </div>
              )}
            </div>
          ) : (

          /* ═══ FULL-VIEW CAROUSEL (default) ═══ */
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
            {filteredCanvasAssets.length > 0 ? (() => {
              const currentAsset = filteredCanvasAssets[canvasCarouselIndex] || filteredCanvasAssets[0];
              if (!currentAsset) return null;
              const agentObj = (typeof AGENTS !== 'undefined' && AGENTS) ? AGENTS.find(a => a.name === currentAsset.agent || a.id === currentAsset.agent) : null;
              const agentColor = agentObj?.color || 'var(--studio-accent)';
              const isTextAsset = ['text', 'lyrics', 'script'].includes((currentAsset.type || '').toLowerCase());

              return (
                <>
                  {/* Carousel navigation bar */}
                  <div style={{
                    display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                    padding: isMobile ? '8px 12px' : '10px 24px',
                    background: 'var(--studio-surface-alt)', borderBottom: '1px solid rgba(var(--studio-ink-rgb),0.05)'
                  }}>
                    <button
                      onClick={() => setCanvasCarouselIndex(i => Math.max(0, i - 1))}
                      disabled={canvasCarouselIndex === 0}
                      className="btn-icon-circle glass"
                      style={{ opacity: canvasCarouselIndex === 0 ? 0.3 : 1, width: '36px', height: '36px' }}
                    >
                      <ChevronLeft size={18} />
                    </button>
                    <div style={{ textAlign: 'center', minWidth: 0, flex: 1 }}>
                      <div style={{ fontSize: '0.9rem', fontWeight: '600', color: 'var(--studio-ink)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {currentAsset.title || 'Untitled'}
                      </div>
                      <div style={{ fontSize: '0.7rem', color: 'var(--studio-muted)', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px' }}>
                        <div style={{ width: 6, height: 6, borderRadius: '50%', background: agentColor }} />
                        {currentAsset.agent} &bull; {canvasCarouselIndex + 1} / {filteredCanvasAssets.length}
                      </div>
                    </div>
                    <button
                      onClick={() => setCanvasCarouselIndex(i => Math.min(filteredCanvasAssets.length - 1, i + 1))}
                      disabled={canvasCarouselIndex >= filteredCanvasAssets.length - 1}
                      className="btn-icon-circle glass"
                      style={{ opacity: canvasCarouselIndex >= filteredCanvasAssets.length - 1 ? 0.3 : 1, width: '36px', height: '36px' }}
                    >
                      <ChevronRight size={18} />
                    </button>
                  </div>

                  {/* Carousel main content area — swipeable */}
                  <div
                    style={{ flex: 1, display: 'flex', flexDirection: 'column', overflowY: 'auto', WebkitOverflowScrolling: 'touch' }}
                    onTouchStart={handleCarouselTouchStart}
                    onTouchEnd={handleCarouselTouchEnd}
                  >
                    {/* Media Display: intentionally dark, unlike the surrounding work surface. */}
                    <div className="studio-media-stage" style={{
                      minHeight: isMobile ? '200px' : '340px',
                      maxHeight: isTextAsset ? (isMobile ? '55vh' : '60vh') : (isMobile ? '50vh' : '60vh'),
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                      background: '#202724', position: 'relative', overflow: 'hidden'
                    }}>
                      {/* Video */}
                      {currentAsset.videoUrl && (
                        <video
                          key={currentAsset.id || canvasCarouselIndex}
                          src={formatVideoSrc(currentAsset.videoUrl)}
                          controls playsInline
                          style={{ width: '100%', maxHeight: '100%', objectFit: 'contain' }}
                          onError={(e) => { e.target.style.display = 'none'; }}
                        />
                      )}
                      {/* Image */}
                      {!currentAsset.videoUrl && currentAsset.imageUrl && (
                        <img
                          key={currentAsset.id || canvasCarouselIndex}
                          src={formatImageSrc(currentAsset.imageUrl)}
                          alt={currentAsset.title || 'Asset'}
                          style={{ width: '100%', maxHeight: '100%', objectFit: 'contain' }}
                          onError={(e) => {
                            e.target.src = 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 200 200"%3E%3Crect fill="%231a1a2e" width="200" height="200"/%3E%3Ctext x="50%25" y="50%25" text-anchor="middle" dy=".3em" fill="%23666" font-family="sans-serif"%3EImage unavailable%3C/text%3E%3C/svg%3E';
                          }}
                        />
                      )}
                      {/* Audio + Text (lyrics/scripts) */}
                      {!currentAsset.videoUrl && !currentAsset.imageUrl && (
                        <div style={{
                          width: '100%', padding: isMobile ? '16px' : '32px', display: 'flex', flexDirection: 'column',
                          background: 'linear-gradient(180deg, rgba(86, 105, 84, 0.05) 0%, rgba(163, 66, 41, 0.05) 100%)',
                          minHeight: '200px', maxHeight: isMobile ? '55vh' : '60vh', overflow: 'hidden'
                        }}>
                          {currentAsset.audioUrl && (
                            <div style={{
                              marginBottom: '16px', background: 'rgba(0,0,0,0.4)', padding: isMobile ? '14px' : '18px',
                              borderRadius: '14px', border: '1px solid rgba(255,255,255,0.1)',
                              display: 'flex', flexDirection: 'column', gap: '10px', flexShrink: 0
                            }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
                                <div className="pulse-icon" style={{ flexShrink: 0 }}>
                                  <Music size={22} className="text-purple" />
                                </div>
                                <div style={{ flex: 1, minWidth: 0 }}>
                                  <div style={{ fontWeight: '600', fontSize: '0.9rem', color: 'white', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                    {currentAsset.title || 'Untitled Track'}
                                  </div>
                                  <div style={{ fontSize: '0.7rem', color: '#c7cdc3', display: 'flex', alignItems: 'center', gap: '4px', marginTop: '2px' }}>
                                    {currentAsset.agent && <span>{currentAsset.agent}</span>}
                                    {currentAsset.bpm && <span> &bull; {currentAsset.bpm} BPM</span>}
                                  </div>
                                </div>
                              </div>
                              <audio
                                ref={canvasAudioRef}
                                key={currentAsset.id || currentAsset.audioUrl}
                                src={formatAudioSrc(currentAsset.audioUrl)}
                                controls preload="metadata"
                                aria-label={`Play ${currentAsset.title || 'saved track'}`}
                                style={{ width: '100%', height: '40px' }}
                                onPlay={(e) => {
                                  document.querySelectorAll('audio, video').forEach(el => {
                                    if (el !== e.target) el.pause();
                                  });
                                }}
                                onError={() => toast.error('Could not load this saved track. Try Fullscreen or Download; your project has not changed.')}
                              />
                            </div>
                          )}
                          {/* Lyrics / Text content — properly styled */}
                          {(currentAsset.content || currentAsset.snippet) && (
                            <div style={{
                              flex: 1, overflowY: 'auto', padding: isMobile ? '16px' : '24px',
                              background: 'rgba(0,0,0,0.3)', borderRadius: '12px',
                              border: '1px solid rgba(255,255,255,0.05)',
                              boxShadow: 'inset 0 2px 10px rgba(0,0,0,0.5)'
                            }}>
                              <div style={{
                                fontFamily: isTextAsset ? "'Georgia', 'Times New Roman', serif" : "'Inter', sans-serif",
                                fontSize: isMobile ? '1rem' : '1.15rem',
                                lineHeight: '2',
                                color: 'rgba(255,255,255,0.92)',
                                whiteSpace: 'pre-wrap',
                                wordWrap: 'break-word',
                                letterSpacing: '0.01em'
                              }}>
                                {(currentAsset.content || currentAsset.snippet)
                                  .split('\n')
                                  .map((line, i) => {
                                    // Style section headers like [Verse 1], [Chorus], etc.
                                    if (/^\[.*\]$/.test(line.trim())) {
                                      return (
                                        <div key={i} style={{
                                          color: '#e5aa8a',
                                          fontWeight: '700',
                                          fontSize: isMobile ? '0.85rem' : '0.95rem',
                                          textTransform: 'uppercase',
                                          letterSpacing: '0.1em',
                                          marginTop: i > 0 ? '20px' : '0',
                                          marginBottom: '8px',
                                          fontFamily: "'Inter', sans-serif"
                                        }}>
                                          {line.trim()}
                                        </div>
                                      );
                                    }
                                    // Empty lines = stanza break
                                    if (line.trim() === '') {
                                      return <div key={i} style={{ height: '12px' }} />;
                                    }
                                    return <div key={i}>{line}</div>;
                                  })}
                              </div>
                            </div>
                          )}
                          {!currentAsset.audioUrl && !(currentAsset.content || currentAsset.snippet) && (
                            <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#c7cdc3', fontStyle: 'italic' }}>
                              No preview content available.
                            </div>
                          )}
                        </div>
                      )}
                      {/* Type Badge overlay */}
                      <div style={{
                        position: 'absolute', top: '10px', left: '10px',
                        background: 'rgba(0,0,0,0.65)', backdropFilter: 'blur(4px)',
                        padding: '4px 10px', borderRadius: '8px', fontSize: '0.7rem',
                        color: 'white', display: 'flex', alignItems: 'center', gap: '4px'
                      }}>
                        {(currentAsset.type?.toLowerCase() === 'video') && <VideoIcon size={10} />}
                        {(currentAsset.type?.toLowerCase() === 'audio' || currentAsset.type?.toLowerCase() === 'vocal') && <Music size={10} />}
                        {(currentAsset.type?.toLowerCase() === 'image' || currentAsset.type?.toLowerCase() === 'visual') && <ImageIcon size={10} />}
                        {(currentAsset.type?.toLowerCase() === 'text' || currentAsset.type?.toLowerCase() === 'lyrics' || currentAsset.type?.toLowerCase() === 'script') && <FileText size={10} />}
                        {currentAsset.type}
                      </div>
                    </div>

                    {/* Metadata Grid */}
                    <div style={{ padding: '12px 20px', display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '10px', flexShrink: 0 }}>
                      {[
                        { label: 'Type', value: currentAsset.type || 'Unknown' },
                        { label: 'Agent', value: currentAsset.agent || 'System' },
                        { label: 'Created', value: currentAsset.date || 'Unknown' }
                      ].map(meta => (
                        <div key={meta.label} style={{
                          background: 'rgba(var(--studio-ink-rgb),0.03)', padding: '8px', borderRadius: '10px', textAlign: 'center'
                        }}>
                          <div style={{ fontSize: '0.6rem', color: 'var(--studio-muted)', marginBottom: '3px', textTransform: 'uppercase', letterSpacing: '0.05em' }}>{meta.label}</div>
                          <div style={{ fontSize: '0.8rem', fontWeight: '600', color: 'var(--studio-ink)' }}>{meta.value}</div>
                        </div>
                      ))}
                    </div>

                    {/* Dot indicators with type icons for carousel position */}
                    {filteredCanvasAssets.length > 1 && (
                      <div style={{
                        display: 'flex', justifyContent: 'center', gap: '6px', padding: '8px 0', flexShrink: 0,
                        alignItems: 'center'
                      }}>
                        {filteredCanvasAssets.slice(0, 20).map((asset, i) => {
                          const isActive = canvasCarouselIndex === i;
                          const assetType = (asset?.type || '').toLowerCase();
                          const TypeIcon = assetType === 'video' ? VideoIcon
                            : (assetType === 'audio' || assetType === 'vocal') ? Music
                            : (assetType === 'image' || assetType === 'visual') ? ImageIcon
                            : FileText;
                          return (
                            <button
                              key={i}
                              onClick={() => setCanvasCarouselIndex(i)}
                              title={asset?.title || `Asset ${i + 1}`}
                              style={{
                                width: isActive ? '24px' : '10px',
                                height: isActive ? '24px' : '10px',
                                borderRadius: isActive ? '12px' : '5px',
                                background: isActive ? 'var(--studio-accent)' : 'rgba(var(--studio-ink-rgb),0.15)',
                                border: 'none', cursor: 'pointer',
                                transition: 'all 0.2s ease', padding: 0,
                                display: 'flex', alignItems: 'center', justifyContent: 'center'
                              }}
                            >
                              {isActive && <TypeIcon size={12} style={{ color: 'var(--studio-ink)' }} />}
                            </button>
                          );
                        })}
                        {filteredCanvasAssets.length > 20 && (
                          <span style={{ fontSize: '0.6rem', color: 'var(--studio-muted)', alignSelf: 'center' }}>+{filteredCanvasAssets.length - 20}</span>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Action Buttons — sticky at bottom */}
                  <div style={{
                    padding: '12px 16px', display: 'flex', gap: '8px', flexWrap: 'wrap',
                    borderTop: '1px solid rgba(var(--studio-ink-rgb),0.06)', flexShrink: 0,
                    background: 'var(--studio-surface-alt)',
                    ...(isMobile ? { paddingBottom: 'max(12px, env(safe-area-inset-bottom))' } : {})
                  }}>
                    <button
                      onClick={() => {
                        try {
                          const mediaUrl = currentAsset.audioUrl || currentAsset.videoUrl || currentAsset.imageUrl;
                          if (!mediaUrl) {
                            if (currentAsset.content || currentAsset.snippet) {
                              const blob = new Blob([currentAsset.content || currentAsset.snippet], { type: 'text/plain' });
                              const url = URL.createObjectURL(blob);
                              const link = document.createElement('a');
                              link.href = url;
                              link.download = `${currentAsset.title || 'asset'}.txt`;
                              document.body.appendChild(link);
                              link.click();
                              document.body.removeChild(link);
                              URL.revokeObjectURL(url);
                              toast.success('Text file downloaded');
                            } else {
                              toast.error('No downloadable content');
                            }
                            return;
                          }
                          const link = document.createElement('a');
                          link.href = mediaUrl;
                          link.download = currentAsset.title || 'download';
                          document.body.appendChild(link);
                          link.click();
                          document.body.removeChild(link);
                          toast.success('Download started');
                        } catch (_err) {
                          toast.error('Download failed');
                        }
                      }}
                      className="btn-pill"
                      style={{ flex: 1, justifyContent: 'center', fontSize: '0.8rem' }}
                    >
                      <Download size={14} /> Download
                    </button>
                    <button
                      onClick={() => {
                        const assetsList = Array.isArray(selectedProject?.assets) ? selectedProject.assets.filter(Boolean) : [];
                        safeOpenPreview(currentAsset, assetsList);
                      }}
                      className="btn-pill"
                      style={{ flex: 1, justifyContent: 'center', fontSize: '0.8rem' }}
                    >
                      <Maximize2 size={14} /> Fullscreen
                    </button>
                    {/* Use as Backing Track — shown for audio/vocal assets */}
                    {currentAsset.audioUrl && (
                      <button
                        onClick={() => {
                          const isAlready = backingTrack && backingTrack.audioUrl === currentAsset.audioUrl;
                          if (isAlready) {
                            setBackingTrack(null);
                            toast.success('Backing track cleared');
                          } else {
                            setBackingTrack({
                              title: currentAsset.title || 'Untitled Beat',
                              audioUrl: currentAsset.audioUrl,
                              bpm: currentAsset.bpm || null,
                              id: currentAsset.id
                            });
                            toast.success(`🎵 "${currentAsset.title || 'Beat'}" set as backing track — vocals & video will sync to it`);
                          }
                        }}
                        className={`btn-pill ${(backingTrack && backingTrack.audioUrl === currentAsset.audioUrl) ? 'primary' : ''}`}
                        style={{ flex: 1, justifyContent: 'center', fontSize: '0.8rem' }}
                      >
                        <Link2 size={14} /> {(backingTrack && backingTrack.audioUrl === currentAsset.audioUrl) ? 'Synced ✓' : 'Sync Track'}
                      </button>
                    )}
                    {(currentAsset.content || currentAsset.snippet) && (
                      <button
                        onClick={() => {
                          navigator.clipboard.writeText(currentAsset.content || currentAsset.snippet || '');
                          toast.success('Text copied');
                        }}
                        className="btn-pill"
                        style={{ flex: 1, justifyContent: 'center', fontSize: '0.8rem' }}
                      >
                        <Copy size={14} /> Copy
                      </button>
                    )}
                    <button
                      onClick={() => {
                        toast((t) => (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                            <span style={{ fontWeight: 600 }}>Delete "{currentAsset.title || 'this asset'}"?</span>
                            <div style={{ display: 'flex', gap: '8px', marginTop: '4px' }}>
                              <button
                                onClick={() => {
                                  toast.dismiss(t.id);
                                  const currentAssets = Array.isArray(selectedProject?.assets) ? selectedProject.assets : [];
                                  const updatedAssets = currentAssets.filter(a => a?.id !== currentAsset.id);
                                  const updated = { ...selectedProject, assets: updatedAssets, updatedAt: new Date().toISOString() };
                                  setSelectedProject(updated);
                                  setProjects(prev => Array.isArray(prev) ? prev.map(p => p.id === updated.id ? updated : p) : [updated]);
                                  // Navigate to next asset or wrap
                                  if (canvasCarouselIndex >= updatedAssets.length) {
                                    setCanvasCarouselIndex(Math.max(0, updatedAssets.length - 1));
                                  }
                                  toast.success('Asset deleted');
                                }}
                                style={{ padding: '6px 16px', background: 'var(--studio-danger)', color: 'var(--studio-on-accent)', border: 'none', borderRadius: '8px', cursor: 'pointer', fontWeight: 600 }}
                              >Delete</button>
                              <button
                                onClick={() => toast.dismiss(t.id)}
                                style={{ padding: '6px 16px', background: 'rgba(var(--studio-ink-rgb),0.1)', color: 'var(--studio-ink)', border: '1px solid rgba(var(--studio-ink-rgb),0.2)', borderRadius: '8px', cursor: 'pointer' }}
                              >Cancel</button>
                            </div>
                          </div>
                        ), { duration: 10000, style: { background: 'var(--studio-surface)', color: 'var(--studio-ink)', borderRadius: '12px' } });
                      }}
                      className="btn-pill"
                      style={{ flex: 1, justifyContent: 'center', fontSize: '0.8rem', color: 'var(--studio-danger)' }}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>

                  {/* ═══ REGENERATE & EDIT ACTIONS ═══ */}
                  <div style={{
                    padding: isMobile ? '8px 12px' : '8px 24px',
                    display: 'flex', gap: '8px', flexWrap: 'wrap',
                    borderTop: '1px solid rgba(var(--studio-ink-rgb),0.06)',
                    background: 'rgba(163, 66, 41, 0.03)'
                  }}>
                    {/* Regenerate — creates new version */}
                    <button
                      onClick={() => handleRegenerateAsset(currentAsset)}
                      disabled={!!regeneratingAssetId}
                      className="btn-pill"
                      style={{
                        flex: 1, justifyContent: 'center', fontSize: '0.8rem',
                        background: 'rgba(163, 66, 41, 0.15)', color: 'var(--studio-accent)',
                        border: '1px solid rgba(163, 66, 41, 0.25)',
                        opacity: regeneratingAssetId ? 0.6 : 1,
                        cursor: regeneratingAssetId ? 'not-allowed' : 'pointer'
                      }}
                    >
                      {regeneratingAssetId === currentAsset.id ? (
                        <><Loader2 size={14} className="spin" /> Regenerating...</>
                      ) : (
                        <><RefreshCw size={14} /> New Version</>
                      )}
                    </button>
                    {/* Edit — inline text edit for text/lyrics assets */}
                    {isTextAsset && (
                      <button
                        onClick={() => {
                          if (editingAssetId === currentAsset.id) {
                            setEditingAssetId(null);
                            setEditDraft('');
                          } else {
                            setEditingAssetId(currentAsset.id);
                            setEditDraft(currentAsset.content || currentAsset.snippet || '');
                          }
                        }}
                        className="btn-pill"
                        style={{
                          flex: 1, justifyContent: 'center', fontSize: '0.8rem',
                          background: editingAssetId === currentAsset.id ? 'rgba(86, 105, 84, 0.15)' : 'rgba(86, 105, 84, 0.12)',
                          color: editingAssetId === currentAsset.id ? 'var(--studio-sage)' : 'var(--studio-sage)',
                          border: editingAssetId === currentAsset.id ? '1px solid rgba(86, 105, 84, 0.3)' : '1px solid rgba(86, 105, 84, 0.2)'
                        }}
                      >
                        {editingAssetId === currentAsset.id ? <><X size={14} /> Cancel Edit</> : <><Edit3 size={14} /> Edit</>}
                      </button>
                    )}
                    {editingAssetId === currentAsset.id && (
                      <button
                        onClick={() => handleSaveInlineEdit(currentAsset)}
                        className="btn-pill"
                        style={{
                          flex: 1, justifyContent: 'center', fontSize: '0.8rem',
                          background: 'rgba(86, 105, 84, 0.2)', color: 'var(--studio-sage)',
                          border: '1px solid rgba(86, 105, 84, 0.3)', fontWeight: '700'
                        }}
                      >
                        <Check size={14} /> Save Changes
                      </button>
                    )}
                  </div>

                  {/* ═══ INLINE TEXT EDITOR (when editing) ═══ */}
                  {editingAssetId === currentAsset.id && isTextAsset && (
                    <div style={{
                      padding: isMobile ? '12px' : '12px 24px',
                      borderTop: '1px solid rgba(86, 105, 84, 0.2)',
                      background: 'rgba(86, 105, 84, 0.03)'
                    }}>
                      <textarea
                        value={editDraft}
                        onChange={(e) => setEditDraft(e.target.value)}
                        style={{
                          width: '100%', minHeight: '200px', maxHeight: '50vh',
                          background: 'var(--studio-surface-alt)', border: '1px solid rgba(86, 105, 84, 0.3)',
                          borderRadius: '12px', padding: '16px', color: 'var(--studio-ink)',
                          fontSize: '0.95rem', lineHeight: '1.8', resize: 'vertical',
                          fontFamily: "'Georgia', serif", outline: 'none'
                        }}
                        placeholder="Edit your lyrics/text here..."
                        autoFocus
                      />
                    </div>
                  )}

                  {/* ═══ INLINE QUICK ACTIONS (contextual) ═══ */}
                  <div style={{
                    padding: isMobile ? '8px 12px' : '8px 24px',
                    display: 'flex', gap: '8px', flexWrap: 'wrap',
                    borderTop: '1px solid rgba(var(--studio-ink-rgb),0.04)'
                  }}>
                    {/* If viewing lyrics/text → offer to generate beat or vocals inline */}
                    {isTextAsset && (
                      <>
                        <button
                          onClick={() => handleRegenerateAsset({ ...currentAsset, type: 'audio', agent: 'Beat Lab', title: 'Beat', id: `audio-stub-${Date.now()}` })}
                          disabled={!!regeneratingAssetId}
                          className="btn-pill"
                          style={{ fontSize: '0.75rem', padding: '5px 12px', background: 'rgba(86, 105, 84, 0.12)', color: 'var(--studio-sage)' }}
                        >
                          {regeneratingAssetId?.startsWith?.('audio') ? <Loader2 size={13} className="spin" /> : <Music size={13} />} Generate Beat
                        </button>
                        <button
                          onClick={() => handleRegenerateAsset({ ...currentAsset, type: 'vocal', agent: 'Vocal Architect', title: 'Vocals', id: `vocal-stub-${Date.now()}`, content: currentAsset.content })}
                          disabled={!!regeneratingAssetId}
                          className="btn-pill"
                          style={{ fontSize: '0.75rem', padding: '5px 12px', background: 'rgba(154, 89, 63, 0.12)', color: 'var(--studio-accent)' }}
                        >
                          {regeneratingAssetId?.startsWith?.('vocal') ? <Loader2 size={13} className="spin" /> : <Mic size={13} />} Add Vocals
                        </button>
                      </>
                    )}
                    {/* If viewing audio/beat → offer to add vocals, visuals, or open session mixer */}
                    {(currentAsset.type || '').toLowerCase() === 'audio' && (
                      <>
                        <button
                          onClick={() => handleRegenerateAsset({ type: 'vocal', agent: 'Vocal Architect', title: 'Vocals', id: `vocal-stub-${Date.now()}` })}
                          disabled={!!regeneratingAssetId}
                          className="btn-pill"
                          style={{ fontSize: '0.75rem', padding: '5px 12px', background: 'rgba(154, 89, 63, 0.12)', color: 'var(--studio-accent)' }}
                        >
                          <Mic size={13} /> Add Vocals
                        </button>
                        <button
                          onClick={() => handleRegenerateAsset({ type: 'image', agent: 'Album Architect', title: 'Artwork', id: `image-stub-${Date.now()}` })}
                          disabled={!!regeneratingAssetId}
                          className="btn-pill"
                          style={{ fontSize: '0.75rem', padding: '5px 12px', background: 'rgba(163, 66, 41, 0.12)', color: 'var(--studio-accent)' }}
                        >
                          <Palette size={13} /> Create Artwork
                        </button>
                        <button
                          onClick={() => setShowStudioSession(true)}
                          className="btn-pill"
                          style={{ fontSize: '0.75rem', padding: '5px 12px', background: 'rgba(86, 105, 84, 0.12)', color: 'var(--studio-sage)' }}
                        >
                          <LayoutGrid size={13} /> Open Mixer
                        </button>
                      </>
                    )}
                    {/* If viewing vocal → offer to mix or create video */}
                    {((currentAsset.type || '').toLowerCase() === 'vocal' || (currentAsset.type || '').toLowerCase() === 'synthesis') && (
                      <>
                        <button
                          onClick={() => setShowStudioSession(true)}
                          className="btn-pill"
                          style={{ fontSize: '0.75rem', padding: '5px 12px', background: 'rgba(86, 105, 84, 0.12)', color: 'var(--studio-sage)' }}
                        >
                          <LayoutGrid size={13} /> Open Mixer
                        </button>
                        <button
                          onClick={() => handleRegenerateAsset({ type: 'video', agent: 'Video Creator', title: 'Video', id: `video-stub-${Date.now()}` })}
                          disabled={!!regeneratingAssetId}
                          className="btn-pill"
                          style={{ fontSize: '0.75rem', padding: '5px 12px', background: 'rgba(163, 66, 41, 0.12)', color: 'var(--studio-accent)' }}
                        >
                          <Film size={13} /> Create Video
                        </button>
                      </>
                    )}
                    {/* If viewing image/visual → offer to create video from it */}
                    {((currentAsset.type || '').toLowerCase() === 'image' || (currentAsset.type || '').toLowerCase() === 'visual') && (
                      <button
                        onClick={() => handleRegenerateAsset({ type: 'video', agent: 'Video Creator', title: 'Video', id: `video-stub-${Date.now()}` })}
                        disabled={!!regeneratingAssetId}
                        className="btn-pill"
                        style={{ fontSize: '0.75rem', padding: '5px 12px', background: 'rgba(163, 66, 41, 0.12)', color: 'var(--studio-accent)' }}
                      >
                        <Film size={13} /> Animate to Video
                      </button>
                    )}
                    {/* If viewing video → offer to open session mixer */}
                    {(currentAsset.type || '').toLowerCase() === 'video' && (
                      <button
                        onClick={() => setShowStudioSession(true)}
                        className="btn-pill"
                        style={{ fontSize: '0.75rem', padding: '5px 12px', background: 'rgba(86, 105, 84, 0.12)', color: 'var(--studio-sage)' }}
                      >
                        <LayoutGrid size={13} /> Open Mixer
                      </button>
                    )}
                  </div>
                </>
              );
            })() : (
              <div style={{
                flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center',
                padding: isMobile ? '24px 16px' : '32px', textAlign: 'center'
              }}>
                <div style={{
                  background: 'rgba(var(--studio-ink-rgb),0.02)', borderRadius: '16px',
                  border: '2px dashed rgba(var(--studio-ink-rgb),0.05)', padding: isMobile ? '32px 16px' : '40px',
                  maxWidth: '500px'
                }}>
                  <Layers size={48} style={{ opacity: 0.2, marginBottom: '16px' }} />
                  <h3 style={{ color: 'var(--studio-muted)', marginBottom: '8px' }}>
                    {pipelineFilter || assetFilter !== 'all' ? 'No matching assets' : 'No generations yet'}
                  </h3>
                  <p style={{ color: 'var(--studio-muted)', opacity: 0.7, maxWidth: '400px', margin: '0 auto 24px auto' }}>
                    {pipelineFilter || assetFilter !== 'all'
                      ? 'Try a different filter or generate new assets with the Orchestrator.'
                      : 'Start by opening the Studio Orchestrator or uploading your own files.'}
                  </p>
                  <button className="btn-pill primary" onClick={() => setShowOrchestrator(true)}>
                    <Sparkles size={16} /> Start Creating
                  </button>
                </div>
              </div>
            )}
          </div>
          )}
      </div>

      {/* ═══════════ SECTION D: COLLAPSIBLE SIDEBAR (OVERLAY) ═══════════ */}
      {showCanvasSidebar && (
        <>
          <div
            onClick={() => setShowCanvasSidebar(false)}
            style={{
              position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)',
              zIndex: 90, backdropFilter: 'blur(4px)'
            }}
          />
          <div style={{
            position: 'fixed', top: 0, right: 0, bottom: 0,
            width: isMobile ? '85vw' : '380px', maxWidth: '420px',
            background: 'var(--studio-surface)',
            borderLeft: '1px solid rgba(var(--studio-ink-rgb),0.08)',
            zIndex: 91, overflowY: 'auto',
            padding: '24px',
            paddingTop: 'calc(24px + env(safe-area-inset-top, 0px))',
            animation: 'slideInFromRight 0.3s ease',
            display: 'flex', flexDirection: 'column', gap: '24px'
          }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <h2 style={{ margin: 0, fontSize: '1.1rem', fontWeight: '700' }}>Project Details</h2>
              <button onClick={() => setShowCanvasSidebar(false)} className="btn-icon-circle glass">
                <X size={18} />
              </button>
            </div>

            {/* Team */}
            <div>
              <h3 style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '12px', fontSize: '0.95rem' }}>
                <UsersIcon size={16} className="text-purple" /> The Team
              </h3>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {selectedProject.agents && selectedProject.agents.length > 0 ? (
                  selectedProject.agents.filter(Boolean).map((agentItem, idx) => {
                    const agentId = typeof agentItem === 'object' ? (agentItem.id || agentItem.name) : agentItem;
                    const agent = (typeof AGENTS !== 'undefined' && AGENTS)
                      ? (AGENTS.find(a => a.id === agentId || a.name === agentId) || (typeof agentItem === 'object' ? agentItem : AGENTS[0] || null))
                      : (typeof agentItem === 'object' ? agentItem : null);
                    if (!agent) return null;
                    const ac = getAgentHex(agent);
                    return (
                      <div
                        key={agent.id || idx}
                        className="haptic-press"
                        onClick={() => setSelectedAgent(agent)}
                        style={{
                          padding: '10px', background: 'rgba(var(--studio-ink-rgb),0.05)', borderRadius: '10px',
                          display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer',
                          border: '1px solid transparent', borderLeft: `3px solid ${ac}`,
                          transition: 'all 0.2s ease'
                        }}
                        onMouseEnter={(e) => { e.currentTarget.style.borderColor = ac; e.currentTarget.style.borderLeftWidth = '3px'; }}
                        onMouseLeave={(e) => { e.currentTarget.style.borderColor = 'transparent'; e.currentTarget.style.borderLeft = `3px solid ${ac}`; }}
                      >
                        <div style={{
                          width: '36px', height: '36px', borderRadius: '50%',
                          background: `${ac}33`,
                          display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0
                        }}>
                          {(typeof agent.icon === 'function') ? <agent.icon size={18} color={ac} /> : <User size={18} color={ac} />}
                        </div>
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                            <span style={{ fontWeight: '600', fontSize: '0.9rem' }}>{agent.name}</span>
                            {agent.category && (
                              <span style={{ padding: '1px 5px', background: `${ac}1A`, color: ac, borderRadius: '5px', fontSize: '0.55rem', fontWeight: '600' }}>{agent.category}</span>
                            )}
                          </div>
                          {agent.capabilities && agent.capabilities.length > 0 && (
                            <div style={{ fontSize: '0.7rem', color: 'var(--studio-muted)', marginTop: '2px' }}>
                              {agent.capabilities.slice(0, 2).join(' · ')}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })
                ) : (
                  <div style={{ fontSize: '0.8rem', color: 'var(--studio-muted)' }}>No agents selected</div>
                )}
                <button
                  onClick={() => setShowAddAgentModal(true)}
                  style={{
                    width: '100%', padding: '10px', border: '1px dashed var(--studio-muted)',
                    borderRadius: '10px', color: 'var(--studio-muted)', background: 'transparent',
                    cursor: 'pointer', fontSize: '0.85rem'
                  }}
                >
                  + Add Agent
                </button>
              </div>
            </div>

            {/* Vision */}
            <div>
              <h3 style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '12px', fontSize: '0.95rem' }}>
                <Book size={16} className="text-cyan" /> Narrative & Vision
              </h3>
              <textarea
                value={selectedProject?.description || ''}
                onChange={(e) => {
                  if (!selectedProject) return;
                  const updated = { ...selectedProject, description: e.target.value };
                  setSelectedProject(updated);
                  setProjects(prev => Array.isArray(prev) ? prev.map(p => p?.id === updated.id ? updated : p) : []);
                }}
                className="narrative-textarea"
                placeholder="Describe your project vision here..."
                style={{
                  width: '100%', minHeight: '120px', background: 'rgba(var(--studio-ink-rgb),0.05)',
                  border: '1px solid rgba(var(--studio-ink-rgb),0.1)', borderRadius: '10px',
                  padding: '12px', color: 'var(--studio-ink)', fontSize: '0.85rem', resize: 'vertical'
                }}
              />
            </div>

            {/* Marketing */}
            <div>
              <h3 style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '12px', fontSize: '0.95rem' }}>
                <Share2 size={16} className="text-pink" /> Marketing
              </h3>

              {selectedProject.socialHandle && (
                <div style={{
                  background: 'rgba(86, 105, 84, 0.1)', borderRadius: '10px', padding: '14px',
                  marginBottom: '12px', border: '1px solid rgba(86, 105, 84, 0.2)'
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '8px' }}>
                    <Share2 size={16} className="text-cyan" />
                    <div>
                      <div style={{ fontWeight: '600', fontSize: '0.9rem' }}>{selectedProject.socialHandle}</div>
                      <div style={{ fontSize: '0.75rem', color: 'var(--studio-muted)', textTransform: 'capitalize' }}>
                        {selectedProject.socialPlatform} &bull; {selectedProject.category}
                      </div>
                    </div>
                  </div>
                  {selectedProject.socialBio && (
                    <div style={{ fontSize: '0.8rem', color: 'var(--studio-muted)', fontStyle: 'italic', padding: '8px', background: 'var(--studio-surface-alt)', borderRadius: '8px' }}>
                      &ldquo;{selectedProject.socialBio}&rdquo;
                    </div>
                  )}
                </div>
              )}

              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                <div style={{
                  padding: '6px 12px', borderRadius: '20px', fontSize: '0.78rem',
                  background: socialConnections.twitter ? 'rgba(29, 161, 242, 0.2)' : 'rgba(var(--studio-ink-rgb),0.1)',
                  color: socialConnections.twitter ? '#1DA1F2' : 'var(--studio-muted)',
                  display: 'flex', alignItems: 'center', gap: '6px'
                }}>
                  <Twitter size={13} /> {socialConnections.twitter ? 'Connected' : 'Link X'}
                </div>
                <div style={{
                  padding: '6px 12px', borderRadius: '20px', fontSize: '0.78rem',
                  background: socialConnections.instagram ? 'rgba(225, 48, 108, 0.2)' : 'rgba(var(--studio-ink-rgb),0.1)',
                  color: socialConnections.instagram ? '#E1306C' : 'var(--studio-muted)',
                  display: 'flex', alignItems: 'center', gap: '6px'
                }}>
                  <Instagram size={13} /> {socialConnections.instagram ? 'Connected' : 'Link IG'}
                </div>
              </div>
            </div>

            {/* Orchestrator Quick-Launch */}
            <div style={{
              padding: '16px', background: 'rgba(163, 66, 41, 0.05)',
              borderRadius: '12px', border: '1px solid rgba(163, 66, 41, 0.2)', marginTop: 'auto'
            }}>
              <h3 style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px', fontSize: '0.95rem', color: 'var(--studio-accent)' }}>
                <Zap size={16} /> Studio Orchestrator
              </h3>
              <p style={{ fontSize: '0.78rem', color: 'var(--studio-muted)', marginBottom: '12px' }}>
                Generate lyrics, beats, visuals & more with one click.
              </p>
              <button
                className="btn-pill primary"
                style={{ width: '100%', justifyContent: 'center' }}
                onClick={() => {
                  setShowOrchestrator(true);
                  setShowCanvasSidebar(false);
                }}
              >
                <Sparkles size={16} /> Open Orchestrator
              </button>
            </div>
          </div>
        </>
      )}
    </div>
    </SectionErrorBoundary>
  );
}
