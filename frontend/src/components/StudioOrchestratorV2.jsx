/* eslint-disable no-use-before-define */
import React, { useState, useEffect, useRef, useCallback, useMemo, Suspense } from 'react';
import { 
  Sparkles, Mic, MicOff, FileText, Video as VideoIcon, RefreshCw, Zap, 
  Music, Image as ImageIcon, Download, FolderPlus, Volume2, VolumeX, X,
  Loader2, Maximize2, Users, Eye, Edit3, Trash2, Copy, Lightbulb,
  Settings, CheckCircle2, User, CircleHelp,
  ChevronDown, Upload, Share2, ExternalLink, Globe, Dna, Disc
} from 'lucide-react';
import { BACKEND_URL, AGENTS, getCreatorMode } from '../constants';
import toast from 'react-hot-toast';
import { db, auth, doc, updateDoc, getDoc } from '../firebase';
import { deleteDoc } from 'firebase/firestore';
import { formatImageSrc, formatAudioSrc, formatVideoSrc } from '../utils/mediaUtils';
import { Analytics } from '../utils/analytics';
import {
  checkpointProductionJob,
  createProductionJob,
  fetchActiveProductionJob
} from '../services/productionJobs';
import StudioOutputActions from './StudioOutputActions';
import './StudioOrchestratorTheme.css';
import { packageSoundtrack, productionJobMatchesProject, recoveredProductionSummary, restoreProductionSteps } from '../utils/productionRecovery.mjs';
import { quickProductionPlan, quickBriefPreferences, songLyricStructure, generatedVocalExcerpt, musicalStageLabel, songDirectionBrief, recoveryOfferVisible, quickSongJourney } from '../utils/quickSongFlow.mjs';
import { LYRIC_FORMAT_ERROR, lyricWritingInstruction, readGeneratedLyrics, songsRepeatLyrics, songPerformancePlan } from '../utils/songwriting.mjs';
import { LATIN_SONG_GENRES, LATIN_GENRE_PRESETS, detectLatinGenre } from '../utils/latinGenres.mjs';
import { collectProjectExport, downloadVerifiedMedia } from '../utils/projectExport.mjs';
import { songSessionState, songStateSignature, mixStateSignature, authoritativeMaster, recoverSongPerformance, replacedSongSource, soundtrackChanged } from '../utils/songSession.mjs';
import { accountStorage, accountRequestHeaders } from '../utils/accountStorage.mjs';
import { vocalGenerationRequest, requestVocalGeneration, requestPackageVocal, vocalTakeAsset, projectWithVocalTake, projectWithCurrentVocal, projectWithAlternateVocal } from '../utils/vocalGeneration.mjs';
import { productionScope, productionPrerequisiteError, unfinishedProductionSteps, mergeCurrentMedia, artworkRequestPrompt, artworkDirectionRequest, confirmProjectSave as confirmCloudProjectSave, currentRunLyrics, TEXT_PROVIDER_PAUSE } from '../utils/productionIntegrity.mjs';
import { restoreProductionConfig, withProductionConfig, mergeProductionAssets } from '../utils/productionProjectConfig.mjs';
import { generationFailureMessage } from '../utils/generationErrors.mjs';
import { BEAT_GENERATION_ENDPOINT, beatGenerationRequest } from '../utils/beatGenerationRequest.mjs';
import { fetchBackendFeatures } from '../utils/backendFeatures.mjs';
import { personalVoiceReadiness, singingVoiceReadiness, personalVoiceCloneLabel, resolvePersonalVoiceSelection } from '../utils/personalVoiceReadiness.mjs';
import SongReferencesPanel from './SongReferencesPanel';
import VocalTakePlayer from './VocalTakePlayer';
import { deliveryReadiness, songAudioIssue } from '../utils/deliveryReadiness.mjs';
import { useSongAudioMetadata } from '../utils/useSongAudioMetadata';
import { restoreProjectOutputs } from '../utils/projectRestore.mjs';

// Dev-only logging — tree-shaken in production
const devLog = import.meta.env.DEV ? (...args) => console.log(...args) : () => {};
const devWarn = import.meta.env.DEV ? (...args) => console.warn(...args) : () => {};

// Safe timeout signal — polyfill for browsers without AbortSignal.timeout()
function createTimeoutSignal(ms) {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), ms);
  // Allow cleanup if fetch resolves before timeout
  controller.signal.addEventListener('abort', () => clearTimeout(id), { once: true });
  return controller.signal;
}

// Lazy load modals and heavy sub-sections (standardizing to React.lazy to prevent 'lazy is not defined' error)
const PreviewModal = React.lazy(() => import('./PreviewModal'));
const RealtimePreviewMixer = React.lazy(() => import('./RealtimePreviewMixer'));
const VocalSynthControls = React.lazy(() => import('./VocalSynthControls'));
const CoverArtEditor = React.lazy(() => import('./CoverArtEditor'));

// Import arrangement editor + its helper (static since we need arrangementToPrompt function)
import ArrangementEditor, { arrangementToPrompt } from './ArrangementEditor';

// Helper to split intro/narrative from creative content
const splitCreativeContent = (text) => {
  if (!text) return { intro: '', content: '' };
  
  // Handle objects/arrays by stringifying
  if (typeof text !== 'string') {
    return { intro: '', content: JSON.stringify(text, null, 2) };
  }
  
  // Look for common content markers indicating the start of the "creative" part
  const markers = [
    /\[Verse/i,
    /\[Chorus/i,
    /\[Hook/i,
    /\[Bridge/i,
    /\[Intro/i,
    /\[Lyrics/i,
    /\[Style/i,
    /\[Hard/i,
    /\[Soft/i,
    /\[Fast/i,
    /\[Slow/i,
    /\(Verse/i,
    /\(Chorus/i,
    /Verse \d+:/i,
    /Chorus:/i,
    /Hook:/i,
    /^\s*Lyrics:\s*$/im,
    /Visual:/i,
    /Concept:/i,
    /Description:/i,
    /Beat Description:/i,
    /BPM:/i,
    /Storyboard:/i,
    /^\[[A-Z]/  // Any uppercase tag at start of line
  ];
  
  let firstMarkerIndex = -1;
  for (const marker of markers) {
    const match = text.match(marker);
    if (match && (firstMarkerIndex === -1 || match.index < firstMarkerIndex)) {
      firstMarkerIndex = match.index;
    }
  }
  
  if (firstMarkerIndex !== -1) {
    return {
      intro: text.substring(0, firstMarkerIndex).trim(),
      content: text.substring(firstMarkerIndex).trim()
    };
  }
  
  // If no markers found, check if it starts with "Here is", "Sure!", etc and try to strip it
  const fluffPrefixes = [
    /^Sure! Here (is|are) some (lyrics|content|a song).*:/i,
    /^Here (is|are) (the|your) (lyrics|song).*:/i,
    /^Okay, here's a concept.*:/i
  ];
  
  for (const prefix of fluffPrefixes) {
    if (prefix.test(text)) {
      const match = text.match(prefix);
      return {
        intro: match[0].trim(),
        content: text.substring(match[0].length).trim()
      };
    }
  }

  // Check for "Summary:" or similar as well
  if (text.includes('Summary:')) {
    const parts = text.split('Summary:');
    return { 
      intro: parts[0].trim(), 
      content: ('Summary: ' + parts[1]).trim() 
    };
  }

  return { intro: '', content: text };
};

// ═══════════════════════════════════════════════════════════════════════════════
// GENRE PRESETS - Smart defaults per genre
// ═══════════════════════════════════════════════════════════════════════════════
const GENRE_PRESETS = {
  'Trap':             { bpm: 140, mood: 'Dark',      structure: 'Full Song', duration: 150 },
  'Drill':            { bpm: 140, mood: 'Dark',      structure: 'Full Song', duration: 150 },
  'Modern Hip-Hop':   { bpm: 130, mood: 'Energetic', structure: 'Full Song', duration: 150 },
  '90s Boom Bap':     { bpm: 90,  mood: 'Chill',     structure: 'Full Song', duration: 150 },
  'R&B / Soul':       { bpm: 100, mood: 'Dreamy',    structure: 'Full Song', duration: 150 },
  'Pop':              { bpm: 120, mood: 'Happy',     structure: 'Full Song', duration: 150 },
  'Rock':             { bpm: 130, mood: 'Energetic', structure: 'Full Song', duration: 150 },
  'Electronic / EDM': { bpm: 128, mood: 'Energetic', structure: 'Full Song', duration: 150 },
  'Lo-Fi':            { bpm: 80,  mood: 'Chill',     structure: 'Loop',      duration: 120 },
  'Afrobeat':         { bpm: 110, mood: 'Energetic', structure: 'Full Song', duration: 150 },
  'Reggaeton':        { bpm: 95,  mood: 'Energetic', structure: 'Full Song', duration: 150 },
  ...LATIN_GENRE_PRESETS,
  'K-Pop':            { bpm: 125, mood: 'Happy',     structure: 'Full Song', duration: 150 },
  'J-Pop':            { bpm: 130, mood: 'Happy',     structure: 'Full Song', duration: 150 },
  'Amapiano':         { bpm: 113, mood: 'Chill',     structure: 'Full Song', duration: 150 },
  'Phonk':            { bpm: 140, mood: 'Dark',      structure: 'Full Song', duration: 150 },
  'Dancehall':        { bpm: 100, mood: 'Energetic', structure: 'Full Song', duration: 150 },
  'Latin Trap':       { bpm: 140, mood: 'Dark',      structure: 'Full Song', duration: 150 },
  'Country':          { bpm: 110, mood: 'Happy',     structure: 'Full Song', duration: 150 },
  'Jazz':             { bpm: 120, mood: 'Chill',     structure: 'Full Song', duration: 150 },
  'Classical':        { bpm: 100, mood: 'Epic',      structure: 'Full Song', duration: 150 },
  'Gospel':           { bpm: 110, mood: 'Epic',      structure: 'Full Song', duration: 150 },
  'Reggae':           { bpm: 80,  mood: 'Chill',     structure: 'Full Song', duration: 150 },
  'Metal':            { bpm: 160, mood: 'Dark',      structure: 'Full Song', duration: 150 },
  'Punk':             { bpm: 170, mood: 'Energetic', structure: 'Full Song', duration: 120 },
  'Funk':             { bpm: 110, mood: 'Energetic', structure: 'Full Song', duration: 150 },
  'Disco':            { bpm: 120, mood: 'Happy',     structure: 'Full Song', duration: 150 },
  'Synthwave':        { bpm: 118, mood: 'Dreamy',    structure: 'Full Song', duration: 150 },
  'Indie':            { bpm: 115, mood: 'Dreamy',    structure: 'Full Song', duration: 150 },
  'Acoustic':         { bpm: 100, mood: 'Chill',     structure: 'Full Song', duration: 150 },
  'Bollywood':        { bpm: 130, mood: 'Energetic', structure: 'Full Song', duration: 150 },
  'Afro-Pop':         { bpm: 105, mood: 'Happy',     structure: 'Full Song', duration: 150 },
  'Cumbia':           { bpm: 95,  mood: 'Happy',     structure: 'Full Song', duration: 150 },
};

const ALL_GENRES = Object.keys(GENRE_PRESETS);

// ═══════════════════════════════════════════════════════════════════════════════
// AUTO-GENRE DETECTION — Scans prompt text for genre keywords
// Returns the best-matching GENRE_PRESETS key, or null if no strong match
// ═══════════════════════════════════════════════════════════════════════════════
const GENRE_KEYWORDS = {
  'Trap':             ['trap', 'trap beat', '808s', 'hi-hats'],
  'Drill':            ['drill', 'uk drill', 'ny drill', 'chicago drill', 'slide'],
  'Modern Hip-Hop':   ['hip hop', 'hip-hop', 'rap', 'bars', 'freestyle', 'cypher'],
  '90s Boom Bap':     ['boom bap', 'boom-bap', '90s hip hop', 'old school rap', 'golden age', 'sample chop'],
  'R&B / Soul':       ['r&b', 'rnb', 'r and b', 'soul', 'slow jam', 'smooth'],
  'Pop':              ['pop song', 'pop music', 'pop hit', 'pop vibe', 'catchy pop', 'mainstream'],
  'Rock':             ['rock', 'guitar riff', 'rock band', 'hard rock', 'alternative rock', 'grunge'],
  'Electronic / EDM': ['edm', 'electronic', 'house music', 'techno', 'dance music', 'rave', 'bass drop', 'dubstep', 'trance'],
  'Lo-Fi':            ['lo-fi', 'lofi', 'lo fi', 'chill beats', 'study beats'],
  'Afrobeat':         ['afrobeat', 'afrobeats', 'afro beat'],
  'Reggaeton':        ['reggaeton', 'perreo'],
  'K-Pop':            ['k-pop', 'kpop', 'k pop', 'korean pop'],
  'J-Pop':            ['j-pop', 'jpop', 'j pop', 'japanese pop'],
  'Amapiano':         ['amapiano', 'piano house'],
  'Phonk':            ['phonk', 'drift phonk', 'memphis'],
  'Dancehall':        ['dancehall', 'dance hall'],
  'Latin Trap':       ['latin trap', 'spanish trap'],
  'Country':          ['country', 'country song', 'Nashville', 'honky tonk', 'bluegrass', 'cowboy'],
  'Jazz':             ['jazz', 'smooth jazz', 'bebop', 'swing', 'jazz fusion'],
  'Classical':        ['classical', 'orchestra', 'symphony', 'concerto', 'piano sonata', 'chamber music'],
  'Gospel':           ['gospel', 'praise', 'worship', 'church', 'hymn'],
  'Reggae':           ['reggae', 'ska', 'dub', 'rasta', 'jamaican'],
  'Metal':            ['metal', 'heavy metal', 'death metal', 'black metal', 'thrash'],
  'Punk':             ['punk', 'punk rock', 'hardcore punk', 'pop punk'],
  'Funk':             ['funk', 'funky', 'groove', 'slap bass'],
  'Disco':            ['disco', 'disco ball', 'dancefloor', 'studio 54'],
  'Synthwave':        ['synthwave', 'retrowave', 'outrun', 'cyberpunk', 'neon'],
  'Indie':            ['indie', 'indie rock', 'indie pop', 'bedroom pop'],
  'Acoustic':         ['acoustic', 'unplugged', 'campfire', 'acoustic guitar'],
  'Bollywood':        ['bollywood', 'hindi song', 'desi beat'],
  'Afro-Pop':         ['afro-pop', 'afro pop', 'afropop'],
  'Cumbia':           ['cumbia'],
};

function detectGenreFromPrompt(text) {
  if (!text) return null;
  const latinGenre = detectLatinGenre(text);
  if (latinGenre) return latinGenre.label;
  const lower = text.toLowerCase();
  let bestMatch = null;
  let bestScore = 0;

  for (const [genre, keywords] of Object.entries(GENRE_KEYWORDS)) {
    for (const kw of keywords) {
      // Word-boundary-aware match to avoid false positives (e.g. "trapped" != "trap")
      const regex = new RegExp(`\\b${kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
      if (regex.test(lower)) {
        // Longer keyword = more specific = higher score
        const score = kw.length;
        if (score > bestScore) {
          bestScore = score;
          bestMatch = genre;
        }
      }
    }
  }
  return bestMatch;
}

// ═══════════════════════════════════════════════════════════════════════════════
// ALL LANGUAGES - Global coverage
// ═══════════════════════════════════════════════════════════════════════════════
const ALL_LANGUAGES = [
  'English', 'Spanish', 'French', 'German', 'Japanese', 'Korean', 'Portuguese',
  'Chinese (Mandarin)', 'Chinese (Cantonese)', 'Hindi', 'Arabic', 'Turkish', 'Russian',
  'Italian', 'Dutch', 'Swedish', 'Norwegian', 'Danish', 'Finnish', 'Polish', 'Czech',
  'Greek', 'Hebrew', 'Thai', 'Vietnamese', 'Indonesian', 'Malay', 'Filipino/Tagalog',
  'Swahili', 'Yoruba', 'Zulu', 'Amharic', 'Persian/Farsi', 'Urdu', 'Bengali',
  'Tamil', 'Telugu', 'Punjabi', 'Ukrainian', 'Romanian', 'Hungarian', 'Croatian', 'Serbian'
];

// ═══════════════════════════════════════════════════════════════════════════════
// OUTPUT FORMAT PRESETS - Platform-optimized profiles
// ═══════════════════════════════════════════════════════════════════════════════
const OUTPUT_PRESETS = {
  'Full Song Release':  { duration: 150, structure: 'Full Song',  outputFormat: 'music',   useBars: false, icon: '💿' },
  'TikTok / Reels':     { duration: 30,  structure: 'Chorus',     outputFormat: 'social',  useBars: false, icon: '📱' },
  'YouTube Music Video': { duration: 150, structure: 'Full Song',  outputFormat: 'music',   useBars: false, icon: '🎬' },
  'Spotify Single':     { duration: 150, structure: 'Radio Edit', outputFormat: 'music',   useBars: false, icon: '🎧' },
  'Ad / Commercial':    { duration: 30,  structure: 'Loop',       outputFormat: 'tv',      useBars: false, icon: '📺' },
  'Podcast Intro':      { duration: 15,  structure: 'Intro',      outputFormat: 'podcast', useBars: false, icon: '🎙️' },
  'Instagram Story':    { duration: 15,  structure: 'Chorus',     outputFormat: 'social',  useBars: false, icon: '📷' },
  'DJ Loop':            { duration: 60,  structure: 'Loop',       outputFormat: 'music',   useBars: true,  icon: '🎛️' },
};

// Skeleton Loader for AI generation
const SkeletonItem = ({ height = '14px', width = '100%', marginBottom = '8px', opacity = 0.1 }) => (
  <div style={{
    height,
    width,
    marginBottom,
    borderRadius: '4px',
    background: 'linear-gradient(90deg, var(--studio-surface-alt, #e4e8dc), var(--studio-accent-soft, #f0ded2), var(--studio-surface-alt, #e4e8dc))',
    opacity: Math.min(1, opacity * 3),
    backgroundSize: '200% 100%',
    animation: 'shimmer 2s infinite linear'
  }} />
);

// Generator Card Component - Agent-page style with full actions
function GeneratorCard({
  slot,
  agentId,
  icon,
  title,
  subtitle,
  color,
  output,
  isLoading,
  mediaType = null,
  mediaUrl = null,
  arGrade = null,
  isGradingAr = false,
  onGradeAr = null,
  onGenerateMedia = null,
  isGeneratingMedia = false,
  onRegenerate = null,
  onEdit = null,
  onDelete = null,
  onDownload = null,
  onSpeak = null,
  isSpeaking = false,
  onMaximize = null,
  onUploadDna = null,
  onClearDna = null,
  onSetAsDna = null,
  dnaUrl = null,
  isUploadingDna = false,
  provider = null,
  onEditCover = null,
  isMaximized = false,
  enableSpeechPreview = true
}) {
  const [showPreview, setShowPreview] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [editText, setEditText] = useState(output || '');
  const [isExpanded, setIsExpanded] = useState(false);
  const [showIntro, setShowIntro] = useState(false);
  const [showArReview, setShowArReview] = useState(false);

  const { intro, content } = splitCreativeContent(output);
  const displayContent = showIntro ? intro : content;

  // 📱 Device responsiveness
  const [isMobile, setIsMobile] = useState(typeof window !== 'undefined' && window.innerWidth < 768);
  useEffect(() => {
    const handleResize = () => setIsMobile(window.innerWidth < 768);
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  // Sync editText when output prop changes - intentional setState in effect for prop sync
  const prevOutputRef = useRef(output);
  useEffect(() => {
    // Only update if output actually changed (avoid loops)
    if (prevOutputRef.current !== output) {
      prevOutputRef.current = output;
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setEditText(output || '');
      setShowArReview(false);
    }
  }, [output]);

  const handleCopy = () => {
    if (output) {
      // If lyrics slot, copy just the content/lyrics by default unless intro is showing
      const textToCopy = (slot === 'lyrics' && !showIntro) ? content : output;
      navigator.clipboard.writeText(textToCopy);
      toast.success(slot === 'lyrics' && !showIntro ? 'Lyrics copied' : 'Copied to clipboard');
    }
  };

  const handleSaveEdit = () => {
    if (onEdit) {
      onEdit(editText);
    }
    setIsEditing(false);
  };

  const agent = AGENTS.find(a => a.id === agentId);
  const agentColor = color || '#a34229';

  return (
    <div className={`generator-card-unified ${agent?.colorClass || ''}`} style={{
      minHeight: isMobile ? 'auto' : '380px',
      padding: 0,
      touchAction: 'manipulation',
      WebkitTapHighlightColor: 'transparent',
      background: 'var(--studio-surface, #fbf8f1)',
      color: 'var(--studio-ink, #202724)',
      border: '1px solid var(--studio-border, #d8d5c9)',
      borderTop: `3px solid ${agentColor}`
    }}>
      {/* Decorative layer retained without a neon glow. */}
      <div style={{
        position: 'absolute',
        top: '-50%',
        left: '-50%',
        width: '200%',
        height: '200%',
        background: 'transparent',
        pointerEvents: 'none'
      }} />

      {/* Header - Agent style */}
      <div className="generator-card-header" style={{
        padding: isMobile ? '8px' : '1.25rem',
        display: 'flex',
        alignItems: 'center',
        gap: isMobile ? '10px' : '12px',
        position: 'relative',
        zIndex: 1
      }}>
        <div className="generator-icon-box">
          {/* Render icon component */}
          {React.createElement(icon, { size: isMobile ? 20 : 24 })}
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <h3 style={{ 
            margin: 0, 
            fontSize: isMobile ? '0.95rem' : '1.125rem', 
            fontWeight: '700',
            color: "var(--studio-ink, #202724)",
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap'
          }}>
            {title}
          </h3>
          <p style={{ 
            margin: '2px 0 0', 
            fontSize: '0.75rem', 
            color: "var(--studio-muted, #646c64)",
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            display: 'flex',
            alignItems: 'center',
            gap: '6px'
          }}>
            {agent?.name || subtitle}
            {agent?.isBeta && (
              <span style={{
                fontSize: '0.6rem',
                padding: '1px 5px',
                background: "var(--studio-accent-soft, #f0ded2)",
                color: "var(--studio-warning, #806023)",
                borderRadius: '4px',
                border: "1px solid var(--studio-border, #d8d5c9)",
                fontWeight: '800',
                letterSpacing: '0.05em'
              }}>BETA</span>
            )}
          </p>
          {agent?.capabilities && agent.capabilities.length > 0 && (
            <div className="agent-cap-pills" style={{ display: 'flex', gap: '4px', flexWrap: 'wrap', marginTop: '4px' }}>
              {agent.category && (
                <span style={{ padding: '1px 5px', background: 'var(--studio-accent-soft, #f0ded2)', color: 'var(--studio-accent, #a34229)', borderRadius: '4px', fontSize: '0.55rem', fontWeight: '600' }}>{agent.category}</span>
              )}
              {agent.capabilities.slice(0, 2).map((cap, i) => (
                <span key={i} style={{ padding: '1px 5px', background: "var(--studio-surface, #fbf8f1)", color: "var(--studio-muted, #646c64)", borderRadius: '4px', fontSize: '0.55rem' }}>{cap}</span>
              ))}
              {/* Reference Style Active Badge */}
              {dnaUrl && (
                <span style={{ padding: '1px 6px', background: "var(--studio-surface-alt, #e4e8dc)", color: "var(--studio-sage, #566954)", borderRadius: '4px', fontSize: '0.55rem', fontWeight: '700', border: "1px solid var(--studio-border, #d8d5c9)" }}>REF ACTIVE</span>
              )}
              {/* Provider Quality Badge */}
              {provider && !isLoading && (output || mediaUrl) && (() => {
                const providerLabels = {
                  'elevenlabs-premium': { label: 'ElevenLabs', tier: 'Premium', color: "#566954" },
                  'elevenlabs': { label: 'ElevenLabs', tier: 'Premium', color: "#566954" },
                  'gemini-tts': { label: 'Gemini TTS', tier: 'Standard', color: "#566954" },
                  'bark': { label: 'Bark', tier: 'Standard', color: "#566954" },
                  'suno': { label: 'Suno', tier: 'Premium', color: "#566954" },
                  'udio': { label: 'Udio', tier: 'Premium', color: "#566954" },
                  'replicate-flux': { label: 'Flux', tier: 'Premium', color: "#566954" },
                  'flux-1.1-pro': { label: 'Flux Pro', tier: 'Premium', color: "#566954" },
                  'nano-banana': { label: 'Gemini', tier: 'Standard', color: "#566954" },
                  'imagen-4': { label: 'Imagen 4', tier: 'Premium', color: "#566954" },
                  'veo-3.0-fast': { label: 'Veo 3.0', tier: 'Premium', color: "#566954" },
                  'veo-2.0': { label: 'Veo 2.0', tier: 'Standard', color: "#566954" },
                  'replicate-minimax': { label: 'Minimax', tier: 'Standard', color: "#566954" },
                };
                const info = providerLabels[provider] || { label: provider, tier: '', color: "#646c64" };
                return (
                  <span style={{ padding: '1px 6px', background: 'var(--studio-surface-alt, #e4e8dc)', color: 'var(--studio-sage, #566954)', borderRadius: '4px', fontSize: '0.55rem', fontWeight: '600', border: '1px solid var(--studio-border, #d8d5c9)' }}>
                    {info.label}{info.tier ? ` (${info.tier})` : ''}
                  </span>
                );
              })()}
            </div>
          )}
        </div>

        {/* Reference Upload Button — upload a sample to guide the AI's style */}
        {onUploadDna && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
            <input
              type="file"
              id={`ref-upload-${slot}`}
              accept={
                slot === 'audio' ? 'audio/*' : 
                slot === 'lyrics' ? '.txt,.doc,.docx,.pdf' : 
                'image/*'
              }
              onChange={onUploadDna}
              style={{ display: 'none' }}
            />
            <button
              onClick={() => document.getElementById(`ref-upload-${slot}`).click()}
              disabled={isUploadingDna}
              title={`Upload a ${slot === 'video' ? 'image' : slot} reference file to guide the AI's style`}
              style={{
                padding: '8px 10px',
                borderRadius: '8px',
                background: dnaUrl ? `${color}20` : "var(--studio-surface, #fbf8f1)",
                border: `1px solid ${dnaUrl ? color + '80' : "var(--studio-border, #d8d5c9)"}`,
                color: dnaUrl ? 'var(--studio-accent, #a34229)' : "var(--studio-muted, #646c64)",
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '5px',
                transition: 'all 0.2s',
                fontSize: '0.72rem',
                fontWeight: '600'
              }}
            >
              {isUploadingDna ? <Loader2 size={14} className="spin" /> : <Upload size={14} />}
              {dnaUrl ? (isMobile ? '✓' : 'Ref ✓') : (isMobile ? '' : 'Reference')}
            </button>
            
            {dnaUrl && (
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  if (onClearDna) onClearDna();
                }}
                title="Remove reference file"
                style={{
                  background: 'none',
                  border: 'none',
                  color: "var(--studio-muted, #646c64)",
                  cursor: 'pointer',
                  padding: '4px'
                }}
              >
                <X size={12} />
              </button>
            )}
          </div>
        )}

        {(isLoading || isGeneratingMedia) && (
          <div style={{
            padding: '6px 12px',
            borderRadius: '20px',
            background: `${color}20`,
            display: 'flex',
            alignItems: 'center',
            gap: '6px'
          }}>
            <Loader2 size={14} color={color} className="spin" />
          <span style={{ fontSize: '0.7rem', color: 'var(--studio-accent, #a34229)', fontWeight: '600' }}>
              {isLoading ? 'Generating...' : 'Creating Media...'}
            </span>
          </div>
        )}
      </div>

      {/* Content Area */}
      <div style={{ 
        flex: 1, 
        padding: isMobile ? '10px 12px' : '16px 20px',
        display: 'flex',
        flexDirection: 'column',
        gap: isMobile ? '8px' : '12px',
        position: 'relative',
        zIndex: 1
      }}>
        {/* Text Output */}
        {!isLoading && output ? (
          <>
            {isEditing ? (
              <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <textarea
                  value={editText}
                  onChange={(e) => setEditText(e.target.value)}
                  style={{
                    flex: 1,
                    padding: isMobile ? '8px' : '12px',
                    borderRadius: '10px',
                    background: "var(--studio-surface-alt, #e4e8dc)",
                    border: `1px solid ${color}40`,
                    color: "var(--studio-ink, #202724)",
                    fontSize: isMobile ? '0.8rem' : '0.9rem',
                    lineHeight: '1.5',
                    resize: 'none',
                    outline: 'none',
                    minHeight: '120px'
                  }}
                  autoFocus
                />
                <div style={{ display: 'flex', gap: '8px' }}>
                  <button
                    onClick={() => setIsEditing(false)}
                    style={{
                      flex: 1,
                      height: '32px',
                      padding: '0 10px',
                      borderRadius: '8px',
                      background: "var(--studio-surface, #fbf8f1)",
                      border: "1px solid var(--studio-border, #d8d5c9)",
                      color: "var(--studio-muted, #646c64)",
                      cursor: 'pointer',
                      fontSize: '0.72rem',
                      fontWeight: '600'
                    }}
                  >
                    Cancel
                  </button>
                  <button
                    onClick={handleSaveEdit}
                    style={{
                      flex: 1,
                      height: '32px',
                      padding: '0 10px',
                      borderRadius: '8px',
                      background: color,
                      border: 'none',
                      color: "var(--studio-ink, #202724)",
                      cursor: 'pointer',
                      fontWeight: '700',
                      fontSize: '0.72rem'
                    }}
                  >
                    Save
                  </button>
                </div>
              </div>
            ) : (
              <div 
                onClick={() => setIsExpanded(!isExpanded)}
                className="lyrics-stanza-view"
                style={{
                  background: "var(--studio-surface-alt, #e4e8dc)",
                  borderRadius: isMobile ? '8px' : '12px',
                  padding: isMobile ? '10px' : '16px',
                  flex: 1,
                  overflow: 'auto',
                  cursor: 'pointer',
                  maxHeight: isExpanded ? (isMobile ? '50vh' : '400px') : (isMobile ? '200px' : '280px'),
                  transition: 'max-height 0.3s ease',
                  position: 'relative'
                }}
              >
                {/* Intro/Summary Toggle */}
                {intro && (
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      setShowIntro(!showIntro);
                    }}
                    style={{
                      position: 'absolute',
                      top: '8px',
                      right: '8px',
                      background: showIntro ? color : "var(--studio-surface, #fbf8f1)",
                      border: 'none',
                      borderRadius: '6px',
                      padding: '4px 8px',
                      fontSize: '0.65rem',
                      fontWeight: '700',
                      color: "var(--studio-ink, #202724)",
                      zIndex: 2,
                      display: 'flex',
                      alignItems: 'center',
                      gap: '4px',
                      boxShadow: showIntro ? 'none' : 'none'
                    }}
                  >
                    {showIntro ? <FileText size={10} /> : <Lightbulb size={10} />}
                    {showIntro ? (slot === 'video' ? 'SHOW STORYBOARD' : 'SHOW LYRICS') : 'SHOW PROMPT'}
                  </button>
                )}

                <div style={{ 
                  fontSize: isMobile ? '0.85rem' : '1rem', 
                  lineHeight: isMobile ? '1.5' : '1.8', 
                  color: "var(--studio-ink, #202724)",
                  margin: 0,
                  whiteSpace: 'pre-wrap',
                  fontFamily: "'Georgia', 'Times New Roman', serif",
                  letterSpacing: '0.01em'
                }}>
                  {/* Format output as stanzas - scene headers get badges for video/storyboard */}
                  {displayContent?.split(/\n\n+/).map((stanza, i, arr) => {
                    const sceneMatch = slot === 'video' && stanza.match(/^(Scene\s*\d+)\s*(\([^)]*\))?:?\s*/i);
                    if (sceneMatch) {
                      const label = sceneMatch[1];
                      const tag = sceneMatch[2] || '';
                      const body = stanza.slice(sceneMatch[0].length);
                      return (
                        <div key={i} style={{ display: 'block', marginBottom: i < arr.length - 1 ? '1em' : 0 }}>
                          <span style={{
                            display: 'inline-flex', alignItems: 'center', gap: '5px',
                            background: `${color}20`, border: `1px solid ${color}40`,
                            borderRadius: '6px', padding: '2px 8px', marginBottom: '4px',
                            fontSize: '0.72rem', fontWeight: '700', color: 'var(--studio-accent, #a34229)',
                            letterSpacing: '0.03em'
                          }}>
                            🎬 {label} {tag}
                          </span>
                          <span style={{ display: 'block', marginTop: '4px' }}>{body}</span>
                        </div>
                      );
                    }
                    return (
                      <span key={i} style={{ display: 'block', marginBottom: i < arr.length - 1 ? '1em' : 0 }}>
                        {stanza}
                      </span>
                    );
                  })}
                </div>
              </div>
            )}
          </>
        ) : isLoading ? (
          <div style={{
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            gap: '12px',
            padding: '4px'
          }}>
            <SkeletonItem width="40%" height="20px" marginBottom="12px" opacity={0.15} />
            <SkeletonItem width="100%" height="14px" />
            <SkeletonItem width="90%" height="14px" />
            <SkeletonItem width="95%" height="14px" />
            <SkeletonItem width="70%" height="14px" marginBottom="20px" />
            
            <SkeletonItem width="100%" height="14px" />
            <SkeletonItem width="85%" height="14px" />
            <SkeletonItem width="40%" height="14px" />

            <div style={{
              marginTop: 'auto',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '10px',
              padding: '12px',
              background: "var(--studio-surface, #fbf8f1)",
              borderRadius: '8px'
            }}>
              <Loader2 size={16} className="spin" color={color} />
              <span style={{ fontSize: '0.75rem', color: "var(--studio-muted, #646c64)", fontWeight: '500' }}>
                {agent?.name ? `${agent.name} is writing...` : 'AI is thinking...'}
              </span>
            </div>
          </div>
        ) : (
          <div style={{
            flex: 1,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexDirection: 'column',
            gap: '8px',
            color: "var(--studio-muted, #646c64)",
            textAlign: 'center',
            padding: '20px'
          }}>
            {React.createElement(icon, { size: 32, style: { opacity: 0.3 } })}
            <span style={{ fontSize: '0.85rem', opacity: 0.5 }}>
              Click "Generate All" to create content
            </span>
          </div>
        )}

        {/* Media Preview Section */}
        {output && mediaType && (
          <div style={{
            background: "var(--studio-surface-alt, #e4e8dc)",
            borderRadius: '12px',
            padding: '12px',
            border: `1px solid ${color}22`
          }}>
            {mediaUrl ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {/* Preview Area */}
                <div 
                  onClick={() => setShowPreview(true)}
                  style={{ 
                    cursor: 'pointer',
                    position: 'relative',
                    borderRadius: '8px',
                    overflow: 'hidden'
                  }}
                >
                  {mediaType === 'audio' && mediaUrl && (
                    <div
                      className="studio-media-stage"
                      onClick={(e) => e.stopPropagation()}
                      style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '12px',
                      padding: '8px'
                    }}>
                      <div style={{
                        width: '40px',
                        height: '40px',
                        borderRadius: '50%',
                        background: 'var(--studio-accent-soft, #f0ded2)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        boxShadow: 'none'
                      }}>
                        <Music size={18} color="var(--studio-ink, #202724)" />
                      </div>
                      <audio
                        src={formatAudioSrc(mediaUrl)}
                        controls
                        style={{ flex: 1, height: '32px' }}
                        onPlay={(e) => {
                          // Stop all other audio and video elements to ensure only one plays
                          document.querySelectorAll('audio, video').forEach(el => {
                            if (el !== e.target) el.pause();
                          });
                        }}
                      />
                    </div>
                  )}
                  {mediaType === 'image' && mediaUrl && (
                    <div className="studio-media-stage" style={{ position: 'relative', borderRadius: '8px' }}>
                      <img 
                        src={formatImageSrc(mediaUrl)}
                        alt="Generated"
                        style={{ 
                          width: '100%', 
                          height: isMobile && !isMaximized ? '160px' : undefined,
                          maxHeight: isMaximized ? (isMobile ? '60svh' : '72vh') : (isMobile ? '160px' : '120px'),
                          objectFit: isMaximized || isMobile ? 'contain' : 'cover',
                          borderRadius: '8px'
                        }}
                        onError={(e) => {
                          devWarn('[GeneratorCard] Image failed to load');
                          e.target.src = 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="200" height="120" viewBox="0 0 200 120"%3E%3Crect fill="%231a1a2e" width="200" height="120"/%3E%3Ctext x="50%25" y="50%25" text-anchor="middle" dy=".3em" fill="%23666" font-size="12" font-family="sans-serif"%3EImage unavailable%3C/text%3E%3C/svg%3E';
                        }}
                      />
                      {/* Hover overlay - CSS only, no JS mouse events for mobile stability */}
                      <div className="image-hover-overlay" style={{
                        position: 'absolute',
                        inset: 0,
                        background: "var(--studio-surface-alt, #e4e8dc)",
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        opacity: 0,
                        borderRadius: '8px',
                        pointerEvents: 'none'
                      }}>
                        <Eye size={24} color="var(--studio-ink, #202724)" />
                      </div>
                      {/* Edit Cover button */}
                      {onEditCover && (
                        <button
                          onClick={(e) => { e.stopPropagation(); onEditCover(); }}
                          style={{
                            position: 'absolute',
                            bottom: '6px',
                            right: '6px',
                            padding: '4px 10px',
                            borderRadius: '6px',
                            background: "var(--studio-surface-alt, #e4e8dc)",
                            border: "1px solid var(--studio-border, #d8d5c9)",
                            color: "var(--studio-ink, #202724)",
                            fontSize: '0.68rem',
                            fontWeight: 700,
                            cursor: 'pointer',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '4px',
                            backdropFilter: 'blur(4px)',
                            zIndex: 2,
                          }}
                        >
                          <Edit3 size={11} /> Edit Cover
                        </button>
                      )}
                      {/* Set as DNA button */}
                      {onSetAsDna && !dnaUrl && (
                        <button
                          onClick={(e) => { e.stopPropagation(); onSetAsDna(); }}
                          title="Save this image as your Visual DNA reference"
                          style={{
                            position: 'absolute',
                            bottom: '6px',
                            left: '6px',
                            padding: '4px 10px',
                            borderRadius: '6px',
                            background: "var(--studio-surface-alt, #e4e8dc)",
                            border: "1px solid var(--studio-border, #d8d5c9)",
                            color: "var(--studio-sage, #566954)",
                            fontSize: '0.68rem',
                            fontWeight: 700,
                            cursor: 'pointer',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '4px',
                            backdropFilter: 'blur(4px)',
                            zIndex: 2,
                          }}
                        >
                          <Dna size={11} /> Set as DNA
                        </button>
                      )}
                    </div>
                  )}
                  {mediaType === 'video' && mediaUrl && (
                    <video className="studio-media-stage"
                      src={formatVideoSrc(mediaUrl)}
                      playsInline
                      style={{ 
                        width: '100%', 
                        aspectRatio: isMobile && !isMaximized ? '16 / 9' : undefined,
                        maxHeight: isMaximized ? (isMobile ? '60svh' : '72vh') : (isMobile ? '192px' : '120px'),
                        objectFit: isMaximized || isMobile ? 'contain' : 'cover',
                        borderRadius: '8px'
                      }}
                      controls
                    />
                  )}
                </div>
              </div>
            ) : isGeneratingMedia ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <SkeletonItem height={mediaType === 'image' || mediaType === 'video' ? '120px' : '44px'} width="100%" opacity={0.2} />
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '4px' }}>
                  <Loader2 size={14} className="spin" color={color} />
                  <span style={{ fontSize: '0.75rem', color: 'var(--studio-accent, #a34229)', fontWeight: '600' }}>
                    {slot === 'lyrics' ? 'Creating vocal performance...' : `Synthesizing ${mediaType}...`}
                  </span>
                </div>
              </div>
            ) : onGenerateMedia ? (
              <button
                className={!isGeneratingMedia ? 'pulse-next-btn' : ''}
                onClick={onGenerateMedia}
                disabled={isGeneratingMedia}
                style={{
                  width: '100%',
                  padding: '12px',
                  borderRadius: '10px',
                  background: `rgba(32, 39, 36,${isGeneratingMedia ? '0.03' : '0.07'})`,
                  border: `1px solid ${color}60`,
                  color: 'var(--studio-accent, #a34229)',
                  fontSize: '0.85rem',
                  fontWeight: '700',
                  cursor: isGeneratingMedia ? 'not-allowed' : 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '8px',
                  transition: 'all 0.2s'
                }}
              >
                {isGeneratingMedia ? (
                  <Loader2 size={16} className="spin" />
                ) : (
                  <>
                    {slot === 'lyrics' && <Mic size={16} />}
                    {mediaType === 'audio' && <Music size={16} />}
                    {mediaType === 'image' && <ImageIcon size={16} />}
                    {mediaType === 'video' && <VideoIcon size={16} />}
                  </>
                )}
                {isGeneratingMedia ? 'Creating...' :
                 slot === 'lyrics' ? 'Next: Create Vocals' :
                 slot === 'audio' ? 'Next: Create Beat Audio' :
                 slot === 'visual' ? 'Next: Create Artwork' :
                 'Next: Create Video'}
              </button>
            ) : null}
          </div>
        )}

        {/* Optional A&R review stays collapsed so it never interrupts creation. */}
        {showArReview && (arGrade || isGradingAr) && output && (
          <div style={{
            margin: '0 12px',
            padding: isMobile ? '10px' : '12px 14px',
            borderRadius: '12px',
            background: isGradingAr ? "var(--studio-surface, #fbf8f1)" :
              arGrade?.overallScore >= 4.5 ? "linear-gradient(135deg, var(--studio-surface, #fbf8f1), var(--studio-accent-soft, #f0ded2))" :
              arGrade?.overallScore >= 3.5 ? "var(--studio-surface-alt, #e4e8dc)" :
              arGrade?.overallScore >= 2.5 ? "var(--studio-surface-alt, #e4e8dc)" :
              "var(--studio-accent-soft, #f0ded2)",
            border: isGradingAr ? "1px solid var(--studio-border, #d8d5c9)" :
              arGrade?.overallScore >= 4.5 ? "1px solid var(--studio-border, #d8d5c9)" :
              arGrade?.overallScore >= 3.5 ? "1px solid var(--studio-border, #d8d5c9)" :
              arGrade?.overallScore >= 2.5 ? "1px solid var(--studio-border, #d8d5c9)" :
              "1px solid var(--studio-border, #d8d5c9)",
            flexShrink: 0
          }}>
            {isGradingAr ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', justifyContent: 'center', padding: '6px 0' }}>
                <div className="animate-pulse" style={{ width: '16px', height: '16px', borderRadius: '50%', background: "linear-gradient(135deg, var(--studio-surface, #fbf8f1), var(--studio-accent-soft, #f0ded2))" }} />
                <span style={{ color: "var(--studio-muted, #646c64)", fontSize: '0.75rem', fontWeight: '600' }}>A&R reviewing...</span>
              </div>
            ) : arGrade && (
              <>
                {/* Header: Verdict + Overall Score */}
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '8px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <span style={{ fontSize: '1.1rem' }}>{
                      arGrade.overallScore >= 4.5 ? '\uD83D\uDC51' :
                      arGrade.overallScore >= 3.5 ? '\uD83D\uDD25' :
                      arGrade.overallScore >= 2.5 ? '\uD83D\uDCDD' : '\uD83D\uDD04'
                    }</span>
                    <div>
                      <div style={{
                        fontSize: '0.82rem',
                        fontWeight: '800',
                        color: arGrade.overallScore >= 4.5 ? "var(--studio-warning, #806023)" :
                          arGrade.overallScore >= 3.5 ? "var(--studio-sage, #566954)" :
                          arGrade.overallScore >= 2.5 ? "var(--studio-sage, #566954)" : "var(--studio-danger, #9a4033)",
                        letterSpacing: '-0.3px'
                      }}>
                        {arGrade.verdict || 'Reviewed'}
                      </div>
                      <div style={{ fontSize: '0.6rem', color: "var(--studio-muted, #646c64)", fontWeight: '600', textTransform: 'uppercase', letterSpacing: '1px' }}>A&R Score</div>
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: '2px' }}>
                    <span style={{
                      fontSize: '1.6rem',
                      fontWeight: '900',
                      background: arGrade.overallScore >= 4.5
                        ? "linear-gradient(135deg, var(--studio-surface, #fbf8f1), var(--studio-accent-soft, #f0ded2))"
                        : arGrade.overallScore >= 3.5
                        ? "linear-gradient(135deg, var(--studio-surface, #fbf8f1), var(--studio-accent-soft, #f0ded2))"
                        : "linear-gradient(135deg, var(--studio-surface, #fbf8f1), var(--studio-accent-soft, #f0ded2))",
                      WebkitBackgroundClip: 'text',
                      WebkitTextFillColor: 'transparent'
                    }}>{arGrade.overallScore}</span>
                    <span style={{ fontSize: '0.75rem', color: "var(--studio-muted, #646c64)", fontWeight: '600' }}>/5</span>
                  </div>
                </div>

                {/* Dimension Bars */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '4px 12px', marginBottom: '8px' }}>
                  {[
                    { label: 'Hook', score: arGrade.hookFactor, icon: '\uD83C\uDFA3' },
                    { label: 'Originality', score: arGrade.originality, icon: '\uD83D\uDCA1' },
                    { label: 'Craft', score: arGrade.technicalCraft, icon: '\uD83D\uDD27' },
                    { label: 'Emotion', score: arGrade.emotionalImpact, icon: '\uD83D\uDC9C' },
                    { label: 'Commercial', score: arGrade.commercialViability, icon: '\uD83D\uDCC8' }
                  ].map(({ label, score, icon: dimIcon }) => (
                    <div key={label} style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                      <span style={{ fontSize: '0.6rem', width: '12px', textAlign: 'center' }}>{dimIcon}</span>
                      <span style={{ fontSize: '0.65rem', color: "var(--studio-muted, #646c64)", width: '58px', fontWeight: '600' }}>{label}</span>
                      <div style={{ flex: 1, height: '5px', borderRadius: '3px', background: "var(--studio-surface, #fbf8f1)", overflow: 'hidden' }}>
                        <div style={{
                          width: `${(score / 5) * 100}%`,
                          height: '100%',
                          borderRadius: '3px',
                          background: score >= 4.5 ? "linear-gradient(135deg, var(--studio-surface, #fbf8f1), var(--studio-accent-soft, #f0ded2))" :
                            score >= 3.5 ? "linear-gradient(135deg, var(--studio-surface, #fbf8f1), var(--studio-accent-soft, #f0ded2))" :
                            score >= 2.5 ? "linear-gradient(135deg, var(--studio-surface, #fbf8f1), var(--studio-accent-soft, #f0ded2))" :
                            "linear-gradient(135deg, var(--studio-surface, #fbf8f1), var(--studio-accent-soft, #f0ded2))",
                          transition: 'width 0.8s ease'
                        }} />
                      </div>
                      <span style={{ fontSize: '0.65rem', fontWeight: '700', width: '16px', textAlign: 'right',
                        color: score >= 4 ? "var(--studio-sage, #566954)" : score >= 3 ? "var(--studio-sage, #566954)" : "var(--studio-danger, #9a4033)"
                      }}>{score}</span>
                    </div>
                  ))}
                </div>

                {/* Feedback */}
                <div style={{
                  fontSize: '0.72rem',
                  color: "var(--studio-muted, #646c64)",
                  lineHeight: '1.4',
                  background: "var(--studio-surface-alt, #e4e8dc)",
                  padding: '8px 10px',
                  borderRadius: '8px'
                }}>
                  <div style={{ marginBottom: '4px' }}>{arGrade.feedback}</div>
                  {arGrade.highlights && (
                    <div style={{ color: "var(--studio-sage, #566954)", fontSize: '0.68rem' }}>
                      <strong>Strength:</strong> {arGrade.highlights}
                    </div>
                  )}
                  {arGrade.suggestion && (
                    <div style={{ color: "var(--studio-warning, #806023)", fontSize: '0.68rem', marginTop: '2px' }}>
                      <strong>Level Up:</strong> {arGrade.suggestion}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        )}
      </div>

      {/* Action Bar */}
      {output && !isEditing && (
        <div style={{
          padding: '10px 14px',
          borderTop: "1px solid var(--studio-border, #d8d5c9)",
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '8px',
          position: 'relative',
          zIndex: 1,
          touchAction: 'manipulation'
        }}>
          {/* Primary actions — left group */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            {/* Speech preview is intentionally absent from music cards. A generated
                vocal stem can still be auditioned from the lyrics card. */}
            {(enableSpeechPreview || (slot === 'lyrics' && mediaUrl)) && <button
              onClick={onSpeak}
              title={isSpeaking ? 'Stop' : (slot === 'lyrics' && mediaUrl) ? 'Play AI Vocals' : 'Text to Speech'}
              style={{
                height: '32px', padding: '0 10px', borderRadius: '8px',
                background: isSpeaking ? `${color}25` : "var(--studio-surface, #fbf8f1)",
                border: `1px solid ${isSpeaking ? color + '60' : "var(--studio-border, #d8d5c9)"}`,
                color: isSpeaking ? 'var(--studio-accent, #a34229)' : "var(--studio-muted, #646c64)",
                cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '5px',
                fontSize: '0.72rem', fontWeight: '600', whiteSpace: 'nowrap',
                touchAction: 'manipulation', WebkitTapHighlightColor: 'transparent'
              }}
            >
              {isSpeaking ? <VolumeX size={13} /> : <Volume2 size={13} />}
              {isSpeaking ? 'Stop' : (slot === 'lyrics' && mediaUrl) ? 'Vocals' : 'TTS'}
            </button>}

            {/* Copy */}
            <button
              onClick={handleCopy}
              title="Copy to Clipboard"
              style={{
                height: '32px', padding: '0 10px', borderRadius: '8px',
                background: "var(--studio-surface, #fbf8f1)",
                border: "1px solid var(--studio-border, #d8d5c9)",
                color: "var(--studio-muted, #646c64)",
                cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '5px',
                fontSize: '0.72rem', fontWeight: '600', whiteSpace: 'nowrap',
                touchAction: 'manipulation', WebkitTapHighlightColor: 'transparent'
              }}
            >
              <Copy size={13} />
              Copy
            </button>

            {/* Edit */}
            <button
              onClick={() => setIsEditing(true)}
              title="Edit Output"
              style={{
                height: '32px', padding: '0 10px', borderRadius: '8px',
                background: "var(--studio-surface, #fbf8f1)",
                border: "1px solid var(--studio-border, #d8d5c9)",
                color: "var(--studio-muted, #646c64)",
                cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '5px',
                fontSize: '0.72rem', fontWeight: '600', whiteSpace: 'nowrap',
                touchAction: 'manipulation', WebkitTapHighlightColor: 'transparent'
              }}
            >
              <Edit3 size={13} />
              Edit
            </button>

            {/* Preview */}
            {(mediaUrl || (output && !mediaType)) && (
              <button
                onClick={() => setShowPreview(true)}
                title="Preview"
                style={{
                  height: '32px', padding: '0 10px', borderRadius: '8px',
                  background: `${color}18`,
                  border: `1px solid ${color}35`,
                  color: 'var(--studio-accent, #a34229)',
                  cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '5px',
                  fontSize: '0.72rem', fontWeight: '700', whiteSpace: 'nowrap',
                  touchAction: 'manipulation', WebkitTapHighlightColor: 'transparent'
                }}
              >
                <Eye size={13} />
                Preview
              </button>
            )}

            {/* Regenerate */}
            {onRegenerate && (
              <button
                onClick={onRegenerate}
                title="Regenerate"
                style={{
                  height: '32px', padding: '0 10px', borderRadius: '8px',
                  background: "var(--studio-surface, #fbf8f1)",
                  border: "1px solid var(--studio-border, #d8d5c9)",
                  color: "var(--studio-muted, #646c64)",
                  cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '5px',
                  fontSize: '0.72rem', fontWeight: '600', whiteSpace: 'nowrap',
                  touchAction: 'manipulation', WebkitTapHighlightColor: 'transparent'
                }}
              >
                <RefreshCw size={13} />
                Redo
              </button>
            )}
          </div>

          {/* Utility actions — right group */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}>
            {/* A&R review is deliberately user-triggered and never gates generation. */}
            {onGradeAr && (
              <button
                onClick={() => {
                  if (arGrade) {
                    setShowArReview(current => !current);
                    return;
                  }
                  setShowArReview(true);
                  if (!isGradingAr) onGradeAr();
                }}
                disabled={isGradingAr}
                title={arGrade ? (showArReview ? 'Hide A&R review' : 'View A&R review') : 'Request an optional A&R review'}
                aria-label={arGrade ? (showArReview ? 'Hide A&R review' : 'View A&R review') : 'Request an optional A&R review'}
                style={{
                  height: '32px', padding: '0 9px', borderRadius: '8px',
                  background: showArReview ? "var(--studio-accent-soft, #f0ded2)" : "var(--studio-surface, #fbf8f1)",
                  border: showArReview ? "1px solid var(--studio-border, #d8d5c9)" : "1px solid var(--studio-border, #d8d5c9)",
                  color: showArReview ? "var(--studio-warning, #806023)" : "var(--studio-muted, #646c64)",
                  cursor: isGradingAr ? 'wait' : 'pointer',
                  display: 'flex', alignItems: 'center', gap: '5px',
                  fontSize: '0.72rem', fontWeight: '700', whiteSpace: 'nowrap',
                  touchAction: 'manipulation', WebkitTapHighlightColor: 'transparent',
                  opacity: isGradingAr ? 0.7 : 1
                }}
              >
                {isGradingAr ? <Loader2 size={13} className="spin" /> : <Sparkles size={13} />}
                A&R
              </button>
            )}

            {/* Maximize */}
            {output && onMaximize && (
              <button
                onClick={onMaximize}
                title="Expand to Fullscreen"
                style={{
                  height: '32px', width: '32px', borderRadius: '8px',
                  background: "var(--studio-surface, #fbf8f1)",
                  border: "1px solid var(--studio-border, #d8d5c9)",
                  color: "var(--studio-muted, #646c64)",
                  cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center',
                  touchAction: 'manipulation', WebkitTapHighlightColor: 'transparent'
                }}
              >
                <Maximize2 size={13} />
              </button>
            )}

            {/* Download */}
            {(output || mediaUrl) && (
              <button
                onClick={onDownload}
                title="Download"
                style={{
                  height: '32px', padding: '0 10px', borderRadius: '8px',
                  background: "var(--studio-surface-alt, #e4e8dc)",
                  border: "1px solid var(--studio-border, #d8d5c9)",
                  color: "var(--studio-sage, #566954)",
                  cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '5px',
                  fontSize: '0.72rem', fontWeight: '700', whiteSpace: 'nowrap',
                  touchAction: 'manipulation', WebkitTapHighlightColor: 'transparent'
                }}
              >
                <Download size={13} />
                Save
              </button>
            )}

            {/* Delete */}
            {onDelete && (
              <button
                onClick={onDelete}
                title="Delete"
                style={{
                  height: '32px', width: '32px', borderRadius: '8px',
                  background: "var(--studio-accent-soft, #f0ded2)",
                  border: "1px solid var(--studio-border, #d8d5c9)",
                  color: "var(--studio-danger, #9a4033)",
                  cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center',
                  touchAction: 'manipulation', WebkitTapHighlightColor: 'transparent'
                }}
              >
                <Trash2 size={13} />
              </button>
            )}
          </div>
        </div>
      )}

      {/* Preview Modal */}
      <Suspense fallback={null}>
        <PreviewModal
          isOpen={showPreview}
          onClose={() => setShowPreview(false)}
          mediaUrl={mediaUrl}
          mediaType={mediaType || 'text'}
          title={title}
          textContent={!mediaType ? output : null}
        />
      </Suspense>

      <style>{`
        /* Desktop-only hover effects */
        @media (hover: hover) and (pointer: fine) {
          .generator-card:hover {
            transform: translateY(-2px);
            box-shadow: 0 8px 24px rgba(32,39,36,0.08);
          }
          .image-hover-overlay {
            transition: opacity 0.2s ease;
          }
          .generator-card:hover .image-hover-overlay {
            opacity: 1 !important;
          }
        }
        /* Mobile touch optimization */
        @media (hover: none) {
          .generator-card {
            transform: none !important;
          }
          .generator-card:active {
            opacity: 0.9;
          }
        }
      `}</style>
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// FINAL MIX SECTION - Pinned to bottom of orchestrator
// ═══════════════════════════════════════════════════════════════════════════════
function ProductionControlHub({
  outputs,
  mediaUrls,
  selectedAgents = {},
  includeVocals = false,
  renderedMixSignature = '',
  audioReview,
  songIdea,
  finalMixPreview,
  creatingFinalMix,
  musicVideoUrl,
  generatingMusicVideo,
  handleGenerateProfessionalMusicVideo,
  handleCreateFinalMix,
  handleCreateProject,
  isMobile,
  orchestratorBpm = 120,
  mixVocalVolume,
  mixBeatVolume,
  setMixVocalVolume,
  setMixBeatVolume,
  mixPreset,
  setMixPreset,
  handleDistributeToSoundCloud,
  handleCreateShareLink,
  handleDownloadMasterMix,
  handleDownloadStemsPack,
  distributing,
  shareLink,
  soundcloudEnabled = false,
  creatorMode = 'artist',
  muxRetryParams,
  autoMuxVideoWithAudio,
  getHeaders,
  visualDnaUrl = null,
  videoDnaUrl = null
}) {
  // Count only requested deliverables. A description is not an audio/image/video
  // file, and restored extras such as `mix` must not inflate selected progress.
  const { selected: selectedOutputKeys, ready: readyOutputs } = deliveryReadiness(outputs, mediaUrls, selectedAgents, includeVocals, audioReview);
  const outputLabels = {
    lyrics: creatorMode === 'creator' ? 'Script' : 'Lyrics',
    audio: creatorMode === 'creator' ? 'Audio' : 'Beat',
    visual: creatorMode === 'creator' ? 'Graphics' : 'Artwork',
    video: 'Video', vocals: 'Sung vocal', master: 'Song master'
  };
  const completedCount = selectedOutputKeys.filter(key => readyOutputs[key]).length;
  const totalSlots = selectedOutputKeys.length;
  const allComplete = totalSlots > 0 && completedCount === totalSlots;
  const hasAnyOutput = Object.values(outputs || {}).some(Boolean) || Object.values(mediaUrls).some(Boolean);
  const progressPercent = totalSlots ? (completedCount / totalSlots) * 100 : 0;
  const remainingLabels = selectedOutputKeys.filter(key => !readyOutputs[key]).map(key => outputLabels[key]);
  const audioSelected = Boolean(selectedAgents.audio || selectedAgents.lyrics);

  // Media presence
  const hasBeat = !!mediaUrls.audio;
  const hasVocalMedia = !!mediaUrls.vocals || !!mediaUrls.lyricsVocal;
  const hasVideo = !!mediaUrls.video;
  const hasVisual = !!mediaUrls.image;
  const hasDnaImage = !!(visualDnaUrl || videoDnaUrl);
  const isSyncAvailable = hasBeat && (hasVideo || hasVisual || !!outputs?.video || hasDnaImage);
  const isSyncComplete = !!musicVideoUrl;

  return (
    <div style={{
      background: allComplete 
        ? "var(--studio-surface, #fbf8f1)"
        : "var(--studio-surface-alt, #e4e8dc)",
      borderRadius: isMobile ? '16px' : '24px',
      padding: isMobile ? '14px' : '28px',
      border: "1px solid var(--studio-border, #d8d5c9)",
      marginTop: '32px',
      position: 'relative',
      overflow: 'visible',
      boxShadow: allComplete ? "none" : 'none',
      transition: 'all 0.5s cubic-bezier(0.4, 0, 0.2, 1)'
    }}>
      {/* Visual background indicator for completion */}
      {allComplete && (
        <div style={{
          position: 'absolute',
          top: 0,
          left: 0,
          right: 0,
          height: '4px',
          background: "linear-gradient(135deg, var(--studio-surface, #fbf8f1), var(--studio-accent-soft, #f0ded2))",
          boxShadow: "none"
        }} />
      )}

      {/* ── SECTION HEADER ── */}
      <div style={{
        display: 'flex',
        flexDirection: isMobile ? 'column' : 'row',
        justifyContent: 'space-between',
        alignItems: isMobile ? 'stretch' : 'center',
        gap: '16px',
        position: 'relative',
        zIndex: 1,
        marginBottom: '24px'
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <div style={{
            width: '44px',
            height: '44px',
            borderRadius: '12px',
            background: allComplete ? "var(--studio-accent-soft, #f0ded2)" : "var(--studio-surface, #fbf8f1)",
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: allComplete ? "var(--studio-sage, #566954)" : "var(--studio-muted, #646c64)",
            border: `1px solid ${allComplete ? "var(--studio-border, #d8d5c9)" : "var(--studio-border, #d8d5c9)"}`
          }}>
            {allComplete ? <Zap size={22} /> : <Settings size={22} />}
          </div>
          <div>
            <h3 style={{ 
              margin: 0, 
              fontSize: '1.3rem', 
              fontWeight: '700',
              color: allComplete ? "var(--studio-ink, #202724)" : "var(--studio-muted, #646c64)",
              display: 'flex',
              alignItems: 'center',
              gap: '8px'
            }}>
              {allComplete ? 'Selected outputs ready' : 'Production Control Hub'}
              {allComplete && <CheckCircle2 size={18} color="var(--studio-sage, #566954)" />}
            </h3>
            <p style={{ margin: '4px 0 0', fontSize: '0.85rem', color: "var(--studio-muted, #646c64)" }}>
              {totalSlots
                ? `${completedCount}/${totalSlots} selected outputs ready • ${totalSlots - completedCount} remaining`
                : 'No outputs selected — choose generators above'}
            </p>
          </div>
        </div>

        {/* Quick Publish */}
        {hasAnyOutput && (
          <button
            onClick={handleCreateProject}
            style={{
              padding: '14px 22px',
              borderRadius: '12px',
              background: allComplete ? "linear-gradient(135deg, var(--studio-surface, #fbf8f1), var(--studio-accent-soft, #f0ded2))" : "var(--studio-surface, #fbf8f1)",
              border: allComplete ? 'none' : "1px solid var(--studio-border, #d8d5c9)",
              color: "var(--studio-ink, #202724)",
              fontWeight: '700',
              fontSize: '0.95rem',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
              boxShadow: allComplete ? "none" : 'none',
              minHeight: '50px'
            }}
          >
            <FolderPlus size={18} />
            Save to Project
          </button>
        )}
      </div>

      {/* ── ASSET STATUS PILLS ── */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginBottom: '20px' }}>
        {[
          { type: 'lyrics', label: 'Lyrics', mediaKey: 'vocals', icon: '📝' },
          { type: 'audio', label: 'Beat', mediaKey: 'audio', icon: '🎵' },
          { type: 'visual', label: 'Artwork', mediaKey: 'image', icon: '🎨' },
          { type: 'video', label: 'Video', mediaKey: 'video', icon: '🎬' }
        ].map(({ type, label, mediaKey, icon }) => {
          const ready = readyOutputs[type];
          const selected = Boolean(selectedAgents[type]);
          const mediaReady = !!mediaUrls[mediaKey];
          return (
            <div key={type} style={{
              padding: '8px 14px',
              borderRadius: '100px',
              fontSize: '0.8rem',
              fontWeight: '600',
              background: ready ? "var(--studio-surface-alt, #e4e8dc)" : "var(--studio-surface, #fbf8f1)",
              color: ready ? "var(--studio-sage, #566954)" : "var(--studio-muted, #646c64)",
              border: `1px solid ${ready ? "var(--studio-border, #d8d5c9)" : "var(--studio-border, #d8d5c9)"}`,
              display: 'flex',
              alignItems: 'center',
              gap: '6px'
            }}>
              <span>{icon}</span> {outputLabels[type] || label}
              {!selected && <span style={{ fontSize: '0.7rem' }}>{ready ? '(saved, not selected)' : '(not selected)'}</span>}
              {ready && <CheckCircle2 size={12} />}
              {mediaReady && <span title="Media file ready" style={{ fontSize: '0.7rem' }}>💎</span>}
            </div>
          );
        })}
      </div>

      {/* ── PRODUCTION TIMELINE (DAW-style) ── */}
      <div className="studio-media-stage" style={{
        background: "var(--studio-surface, #fbf8f1)",
        borderRadius: '16px',
        padding: '20px',
        border: "2px solid var(--studio-border, #d8d5c9)",
        boxShadow: "none",
        marginBottom: '24px'
      }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
          <div>
            <span style={{ fontSize: '0.85rem', color: "var(--studio-sage, #566954)", fontWeight: '900', textTransform: 'uppercase', letterSpacing: '0.1em' }}>🎚️ Production Timeline</span>
            <div style={{ fontSize: '0.65rem', color: "var(--studio-muted, #646c64)", marginTop: '4px' }}>Multi-Track Overview</div>
          </div>
          <span style={{ fontSize: '0.75rem', color: "var(--studio-sage, #566954)", fontWeight: '700', background: "var(--studio-surface-alt, #e4e8dc)", padding: '6px 12px', borderRadius: '8px' }}>{orchestratorBpm} BPM • STEREO</span>
        </div>
        
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          {[
            { label: 'BEAT', type: 'audio', color: "#566954" },
            { label: 'VOCALS', type: 'lyrics', color: "#566954" },
            { label: 'VISUALS', type: 'visual', color: "#806023" },
            { label: 'VIDEO', type: 'video', color: "#9a4033" }
          ].map(track => (
            <div key={track.label} style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
              <div style={{ 
                width: '70px', 
                fontSize: '0.65rem', 
                fontWeight: '800', 
                color: outputs[track.type] ? 'var(--studio-ink, #f3efe5)' : "var(--studio-muted, #646c64)",
                letterSpacing: '0.05em'
              }}>
                {track.label}
              </div>
              <div style={{ 
                flex: 1, 
                height: '24px', 
                background: "var(--studio-surface, #fbf8f1)",
                borderRadius: '4px', 
                position: 'relative',
                overflow: 'hidden',
                border: "1px solid var(--studio-border, #d8d5c9)"
              }}>
                {outputs[track.type] && (
                  <div style={{ 
                    position: 'absolute', 
                    left: 0, 
                    top: 0, 
                    bottom: 0, 
                    width: mediaUrls[track.type === 'lyrics' ? 'vocals' : (track.type === 'visual' ? 'image' : track.type)] ? '100%' : '30%',
                    background: `linear-gradient(90deg, ${track.color}40, ${track.color}80)`,
                    borderRight: `2px solid ${track.color}`,
                    transition: 'width 1s ease-in-out'
                  }}>
                    {(track.type === 'audio' || track.type === 'lyrics') && (
                       <div style={{ display: 'flex', alignItems: 'center', gap: '2px', height: '100%', paddingLeft: '8px', opacity: 0.5 }}>
                          {[...Array(20)].map((_, i) => (
                            <div key={i} style={{ width: '2px', height: `${Math.random() * 80}%`, background: track.color, borderRadius: '2px' }} />
                          ))}
                       </div>
                    )}
                  </div>
                )}
              </div>
              <div style={{ width: '16px', height: '16px', borderRadius: '50%', background: outputs[track.type] ? "var(--studio-surface-alt, #e4e8dc)" : "var(--studio-surface, #fbf8f1)", display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                 {outputs[track.type] && <CheckCircle2 size={10} color="var(--studio-ink, #202724)" />}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* ── WHAT'S NEXT GUIDE ── contextual guidance based on current state */}
      {(
        <div style={{
          background: "linear-gradient(135deg, var(--studio-surface, #fbf8f1), var(--studio-accent-soft, #f0ded2))",
          borderRadius: '14px',
          padding: '16px 20px',
          border: "1px solid var(--studio-border, #d8d5c9)",
          marginBottom: '24px',
          display: 'flex',
          alignItems: 'flex-start',
          gap: '12px'
        }}>
          <Lightbulb size={20} style={{ color: "var(--studio-sage, #566954)", flexShrink: 0, marginTop: '2px' }} />
          <div>
            <div style={{ fontSize: '0.85rem', fontWeight: '700', color: "var(--studio-sage, #566954)", marginBottom: '6px' }}>
              What to do next
            </div>
            <div style={{ fontSize: '0.8rem', color: "var(--studio-muted, #646c64)", lineHeight: '1.6' }}>
              {!totalSlots ? (
                <>Choose the generators you want above. Existing outputs stay available to save and review.</>
              ) : allComplete ? (
                <>Listen to your selected outputs before saving them to your project.</>
              ) : !songIdea?.trim() ? (
                <>Review your brief above before creating <strong>{remainingLabels.join(', ')}</strong>. Only your selected outputs count toward this progress.</>
              ) : (
                <>Still to create: <strong>{remainingLabels.join(', ')}</strong>. Use the selected generator cards above to finish these outputs. A text description alone does not count as a finished audio, artwork, or video file. You can save progress at any time.</>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ── MIXING CONSOLE ── always visible with guidance */}
      <div style={{
        background: "var(--studio-surface, #fbf8f1)",
        borderRadius: '16px',
        padding: isMobile ? '16px' : '24px',
        border: "1px solid var(--studio-border, #d8d5c9)",
        marginBottom: '24px',
        boxShadow: "none",
        opacity: (hasBeat || hasVocalMedia) ? 1 : 0.7
      }}>
        {/* Mixing Header with Instructions */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '20px' }}>
          <div>
            <h4 style={{ margin: '0 0 6px', fontSize: '1.1rem', fontWeight: '700', color: "var(--studio-sage, #566954)", display: 'flex', alignItems: 'center', gap: '8px' }}>
              🎛️ Mixing Console
            </h4>
            <p style={{ margin: 0, fontSize: '0.8rem', color: "var(--studio-muted, #646c64)", lineHeight: '1.5', maxWidth: '500px' }}>
              {!audioSelected && !hasBeat && !hasVocalMedia
                ? 'Optional audio tool — mixing is not required for your selected outputs. Add audio only if you want to make a mix.'
                : !hasBeat && !hasVocalMedia
                ? 'Generate a beat and vocals above to unlock the mixing console. Your tracks will be combined and mastered here.'
                : hasBeat && hasVocalMedia 
                  ? 'Vocal clarity is primary by default. Choose a preset → adjust the sliders → hit "Create Mix" to combine your beat and vocals into a mastered track.'
                  : hasBeat 
                    ? 'Beat audio is ready. Generate vocals to unlock mixing, or create a mix with beat-only.'
                    : 'Vocal audio is ready. Generate a beat to unlock full mixing.'}
              </p>
            </div>
            {mediaUrls.mixedAudio && (
              <div style={{
                padding: '6px 14px',
                borderRadius: '20px',
                background: "var(--studio-surface-alt, #e4e8dc)",
                border: "1px solid var(--studio-border, #d8d5c9)",
                color: "var(--studio-sage, #566954)",
                fontSize: '0.75rem',
                fontWeight: '700',
                display: 'flex',
                alignItems: 'center',
                gap: '6px'
              }}>
                <CheckCircle2 size={12} /> Mixed
              </div>
            )}
          </div>

          {/* Mix Preset Cards — larger, with descriptions */}
          {hasBeat && hasVocalMedia && (
            <div style={{ marginBottom: '20px' }}>
              <div style={{ fontSize: '0.75rem', fontWeight: '700', color: "var(--studio-muted, #646c64)", marginBottom: '10px', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                Step 1: Choose a Mix Style
              </div>
              <div style={{
                display: 'grid',
                gridTemplateColumns: isMobile ? 'repeat(2, 1fr)' : 'repeat(6, 1fr)',
                gap: '8px'
              }}>
                {[
                  { id: 'vocal-focus', label: '🎙️ Vocal First', desc: 'Clear lead, beat tucked', vol: { vocal: 0.95, beat: 0.48 } },
                  { id: 'rapper-over-beat', label: '🎤 Rapper', desc: 'Vocals forward, heavy 808s', vol: { vocal: 0.90, beat: 0.55 } },
                  { id: 'singer-over-beat', label: '🎵 Singer', desc: 'Warm & balanced blend', vol: { vocal: 0.80, beat: 0.65 } },
                  { id: 'social-viral', label: '📱 Social', desc: 'Loud & punchy for TikTok', vol: { vocal: 0.90, beat: 0.60 } },
                  { id: 'podcast-intro', label: '🎙️ Podcast', desc: 'Voice-first, soft background', vol: { vocal: 0.85, beat: 0.40 } },
                  { id: 'tv-commercial', label: '📺 Broadcast', desc: 'Broadcast-safe dynamics', vol: { vocal: 0.85, beat: 0.50 } }
                ].map(preset => (
                  <button
                    key={preset.id}
                    onClick={() => {
                      setMixPreset(preset.id);
                      setMixVocalVolume(preset.vol.vocal);
                      setMixBeatVolume(preset.vol.beat);
                    }}
                    style={{
                      padding: '10px 8px',
                      borderRadius: '10px',
                      background: mixPreset === preset.id ? "var(--studio-surface-alt, #e4e8dc)" : "var(--studio-surface, #fbf8f1)",
                      border: `1px solid ${mixPreset === preset.id ? "var(--studio-border, #d8d5c9)" : "var(--studio-border, #d8d5c9)"}`,
                      color: mixPreset === preset.id ? "var(--studio-sage, #566954)" : "var(--studio-muted, #646c64)",
                      cursor: 'pointer',
                      transition: 'all 0.2s',
                      textAlign: 'center',
                      minHeight: '52px',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      justifyContent: 'center',
                      boxShadow: mixPreset === preset.id ? "none" : 'none'
                    }}
                  >
                    <div style={{ fontSize: '0.88rem', fontWeight: '700', marginBottom: '3px' }}>{preset.label}</div>
                    <div style={{ fontSize: '0.62rem', opacity: 0.65, lineHeight: '1.3' }}>{preset.desc}</div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Volume Sliders — bigger, clearer */}
          {hasBeat && hasVocalMedia && setMixVocalVolume && setMixBeatVolume && (
            <div style={{ marginBottom: '20px' }}>
              <div style={{ fontSize: '0.75rem', fontWeight: '700', color: "var(--studio-muted, #646c64)", marginBottom: '10px', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                Step 2: Fine-Tune Volumes
              </div>
              <div style={{
                display: 'flex',
                flexDirection: 'column',
                gap: '14px',
                padding: '16px',
                background: "var(--studio-surface-alt, #e4e8dc)",
                borderRadius: '12px',
                border: "1px solid var(--studio-border, #d8d5c9)"
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                  <div style={{ width: '80px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <Music size={14} style={{ color: "var(--studio-sage, #566954)" }} />
                    <span style={{ fontSize: '0.8rem', fontWeight: '700', color: "var(--studio-sage, #566954)" }}>Beat</span>
                  </div>
                  <input
                    type="range"
                    min="0"
                    max="1"
                    step="0.05"
                    value={mixBeatVolume}
                    onChange={(e) => setMixBeatVolume(parseFloat(e.target.value))}
                    style={{ flex: 1, accentColor: "var(--studio-sage, #566954)", height: '6px' }}
                  />
                  <span style={{ fontSize: '0.85rem', color: "var(--studio-sage, #566954)", fontWeight: '700', width: '42px', textAlign: 'right' }}>{Math.round(mixBeatVolume * 100)}%</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                  <div style={{ width: '80px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <Mic size={14} style={{ color: "var(--studio-sage, #566954)" }} />
                    <span style={{ fontSize: '0.8rem', fontWeight: '700', color: "var(--studio-sage, #566954)" }}>Vocal</span>
                  </div>
                  <input
                    type="range"
                    min="0"
                    max="1"
                    step="0.05"
                    value={mixVocalVolume}
                    onChange={(e) => setMixVocalVolume(parseFloat(e.target.value))}
                    style={{ flex: 1, accentColor: "var(--studio-sage, #566954)", height: '6px' }}
                  />
                  <span style={{ fontSize: '0.85rem', color: "var(--studio-sage, #566954)", fontWeight: '700', width: '42px', textAlign: 'right' }}>{Math.round(mixVocalVolume * 100)}%</span>
                </div>
              </div>
            </div>
          )}

          {authoritativeMaster(mediaUrls, finalMixPreview) && <section aria-label="Rendered master audition" style={{ margin: '16px 0' }}>
            <strong>Listen to the actual master</strong>
            <p style={{ fontSize: '.8rem', lineHeight: 1.5 }}>This is the same audio file that is saved and downloaded.
              {renderedMixSignature === 'provider-original' ? ' Original song mix; render a new mix to apply your fader settings.'
                : renderedMixSignature && renderedMixSignature !== mixStateSignature(mediaUrls, { mixPreset, mixVocalVolume, mixBeatVolume }) ? ' Settings changed: render a new mix to hear those changes.' : ' Review balance, timing and artifacts before release.'}</p>
            <audio key={authoritativeMaster(mediaUrls, finalMixPreview)} controls preload="metadata" src={authoritativeMaster(mediaUrls, finalMixPreview)} style={{ width: '100%' }}
              onError={() => toast.error('The saved master could not be played. Retry its download or render; no speech substitute will play.')} />
            {audioReview?.masterIssue && <p role="status">{audioReview.masterIssue}</p>}
          </section>}
          <details><summary style={{ cursor: 'pointer', padding: '12px 0' }}>Audition individual stems (optional)</summary>
          <p style={{ fontSize: '.8rem', lineHeight: 1.5 }}>This browser blend is approximate. Solo and mute only affect this audition; they are not exported. Use the Producer Canvas for saved lane-level control. Render a mix above to hear final processing.</p>
          <Suspense fallback={null}>
            <RealtimePreviewMixer
              beatUrl={mediaUrls.audio}
              vocalUrl={mediaUrls.vocals || mediaUrls.lyricsVocal}
              beatVolume={mixBeatVolume}
              vocalVolume={mixVocalVolume}
              onBeatVolumeChange={setMixBeatVolume}
              onVocalVolumeChange={setMixVocalVolume}
              isMobile={isMobile}
            />
          </Suspense>
          </details>

          {/* Create Mix + Preview buttons */}
          <div style={{ marginTop: '16px' }}>
            <div style={{ fontSize: '0.75rem', fontWeight: '700', color: "var(--studio-muted, #646c64)", marginBottom: '10px', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
              {hasBeat && hasVocalMedia ? 'Step 3: Export Your Mix' : 'Export'}
            </div>
            <div style={{ display: 'flex', flexDirection: isMobile ? 'column' : 'row', gap: '10px', flexWrap: 'wrap' }}>
              <button
                onClick={() => {
                  if (hasBeat || hasVocalMedia) {
                    handleCreateFinalMix();
                  } else {
                    toast('Generate beat or vocals first to create a mix', { icon: 'ℹ️' });
                  }
                }}
                disabled={(!hasBeat && !hasVocalMedia) || creatingFinalMix}
                style={{
                  padding: '14px 28px',
                  borderRadius: '12px',
                  background: (hasBeat || hasVocalMedia)
                    ? "linear-gradient(135deg, var(--studio-surface, #fbf8f1), var(--studio-accent-soft, #f0ded2))"
                    : "var(--studio-surface, #fbf8f1)",
                  border: (hasBeat || hasVocalMedia) ? 'none' : "1px solid var(--studio-border, #d8d5c9)",
                  color: (hasBeat || hasVocalMedia) ? "var(--studio-ink, #202724)" : "var(--studio-muted, #646c64)",
                  fontWeight: '700',
                  fontSize: '0.95rem',
                  cursor: (hasBeat || hasVocalMedia) && !creatingFinalMix ? 'pointer' : 'default',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '10px',
                  boxShadow: "none",
                  transition: 'all 0.3s ease',
                  flex: 1,
                  justifyContent: 'center',
                  minHeight: '50px'
                }}
              >
                {creatingFinalMix ? (
                  <><Loader2 size={18} className="spin" /> Mixing & Mastering...</>
                ) : (
                  <><Zap size={18} /> Create Mix</>
                )}
              </button>

              {finalMixPreview && (
                <button
                  onClick={handleDownloadMasterMix}
                  style={{
                    padding: '14px 24px',
                    borderRadius: '12px',
                    background: "var(--studio-surface-alt, #e4e8dc)",
                    border: "1px solid var(--studio-border, #d8d5c9)",
                    color: "var(--studio-sage, #566954)",
                    fontWeight: '700',
                    fontSize: '0.95rem',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                    minHeight: '50px'
                  }}
                >
                  <Download size={18} /> Download Mix
                </button>
              )}

              {/* DAW Export — Stems Pack for Pro Tools / Logic / Ableton */}
              {(hasBeat || hasVocalMedia) && (
                <button
                  onClick={handleDownloadStemsPack}
                  style={{
                    padding: '14px 18px',
                    borderRadius: '12px',
                    background: "var(--studio-surface-alt, #e4e8dc)",
                    border: "1px solid var(--studio-border, #d8d5c9)",
                    color: "var(--studio-sage, #566954)",
                    fontWeight: '700',
                    fontSize: '0.88rem',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                    minHeight: '50px'
                  }}
                  title="Export 24-bit WAV stems with BPM metadata and check their timing against the master"
                >
                  <Download size={16} /> DAW Stems (WAV)
                </button>
              )}
            </div>
          </div>

        {/* Empty state when no audio */}
        {!hasBeat && !hasVocalMedia && (
          <div style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            padding: '24px 16px',
            gap: '12px',
            textAlign: 'center'
          }}>
            <div style={{ fontSize: '2rem', opacity: 0.4 }}>🎚️</div>
            <p style={{ margin: 0, fontSize: '0.85rem', color: "var(--studio-muted, #646c64)", maxWidth: '400px', lineHeight: '1.5' }}>
              {audioSelected
                ? 'Once audio is ready, you can choose whether to combine tracks and export a mix here.'
                : 'Your selected outputs do not require audio. This console remains available if you choose to add it later.'}
            </p>
          </div>
        )}
      </div>

      {/* ── VIDEO SYNC SECTION ── always visible */}
      <div style={{
        background: isSyncAvailable 
          ? "linear-gradient(135deg, var(--studio-surface, #fbf8f1), var(--studio-accent-soft, #f0ded2))"
          : "var(--studio-surface-alt, #e4e8dc)",
        borderRadius: '14px',
        padding: '16px 20px',
        border: `1px solid ${isSyncAvailable ? "var(--studio-border, #d8d5c9)" : "var(--studio-border, #d8d5c9)"}`,
        marginBottom: '16px',
        display: 'flex',
        flexDirection: isMobile ? 'column' : 'row',
        alignItems: isMobile ? 'stretch' : 'center',
        justifyContent: 'space-between',
        gap: '12px',
        opacity: isSyncAvailable ? 1 : 0.6
      }}>
        <div>
          <div style={{ fontSize: '0.9rem', fontWeight: '700', color: isSyncAvailable ? "var(--studio-accent, #a34229)" : "var(--studio-muted, #646c64)", marginBottom: '4px', display: 'flex', alignItems: 'center', gap: '8px' }}>
            🎬 Music Video Sync
            {isSyncComplete && <CheckCircle2 size={14} color="var(--studio-sage, #566954)" />}
          </div>
          <p style={{ margin: 0, fontSize: '0.78rem', color: "var(--studio-muted, #646c64)", lineHeight: '1.4' }}>
            {!isSyncAvailable
              ? `Need a beat${!hasBeat ? '' : ' ✓'} + image or video${!(hasVideo || hasVisual || !!outputs?.video) ? '' : ' ✓'} to create a music video.`
              : isSyncComplete 
                ? 'Your video is synced with your audio. You can re-sync if you updated the mix.'
                : 'Combine your album art or generated video with your mixed audio into a shareable music video.'}
          </p>
        </div>
        <button
          onClick={isSyncAvailable ? handleGenerateProfessionalMusicVideo : () => toast('Generate a beat and image/video first to create a music video', { icon: '🎬' })}
          disabled={generatingMusicVideo || !isSyncAvailable}
          style={{
            padding: '13px 24px',
            borderRadius: '12px',
            background: !isSyncAvailable ? "var(--studio-surface, #fbf8f1)" : isSyncComplete ? "var(--studio-surface-alt, #e4e8dc)" : "var(--studio-accent-soft, #f0ded2)",
            border: `1px solid ${!isSyncAvailable ? "var(--studio-border, #d8d5c9)" : isSyncComplete ? "var(--studio-border, #d8d5c9)" : "var(--studio-border, #d8d5c9)"}`,
            color: !isSyncAvailable ? "var(--studio-muted, #646c64)" : isSyncComplete ? "var(--studio-sage, #566954)" : "var(--studio-accent, #a34229)",
            fontWeight: '700',
            fontSize: '0.88rem',
            cursor: (generatingMusicVideo || !isSyncAvailable) ? 'not-allowed' : 'pointer',
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            whiteSpace: 'nowrap',
            minHeight: '50px'
          }}
        >
          {generatingMusicVideo ? (
            <><RefreshCw size={16} className="spin" /> Syncing...</>
          ) : isSyncComplete ? (
            <><VideoIcon size={16} /> Re-Sync Video</>
          ) : (
            <><VideoIcon size={16} /> Create Music Video</>
          )}
        </button>

        {/* Retry Mux button — shown when audio+video mux fails */}
        {muxRetryParams && (
          <button
            onClick={async () => {
              toast.loading('Retrying audio sync...', { id: 'retry-mux' });
              const headers = await getHeaders();
              const success = await autoMuxVideoWithAudio(muxRetryParams.videoUrl, muxRetryParams.audioUrl, headers);
              if (success) {
                toast.success('Audio synced to video!', { id: 'retry-mux' });
              } else {
                toast.error('Retry failed', { id: 'retry-mux' });
              }
            }}
            style={{
              padding: '13px 18px',
              borderRadius: '12px',
              background: "var(--studio-accent-soft, #f0ded2)",
              border: "1px solid var(--studio-border, #d8d5c9)",
              color: "var(--studio-danger, #9a4033)",
              fontWeight: '700',
              fontSize: '0.88rem',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              whiteSpace: 'nowrap',
              minHeight: '50px'
            }}
          >
            <RefreshCw size={14} /> Retry Mux
          </button>
        )}
      </div>
      {/* ── DISTRIBUTE & GO VIRAL ── always visible */}
      <div style={{
        background: (finalMixPreview || mediaUrls.mixedAudio) 
          ? "linear-gradient(135deg, var(--studio-surface, #fbf8f1), var(--studio-accent-soft, #f0ded2))"
          : "var(--studio-surface-alt, #e4e8dc)",
        borderRadius: '14px',
        padding: '16px 20px',
        border: `1px solid ${(finalMixPreview || mediaUrls.mixedAudio) ? "var(--studio-border, #d8d5c9)" : "var(--studio-border, #d8d5c9)"}`,
        marginBottom: '16px',
        opacity: (finalMixPreview || mediaUrls.mixedAudio) ? 1 : 0.6
      }}>
        <div style={{ fontSize: '0.75rem', fontWeight: '700', color: "var(--studio-muted, #646c64)", marginBottom: '12px', textTransform: 'uppercase', letterSpacing: '0.06em', display: 'flex', alignItems: 'center', gap: '6px' }}>
            <Globe size={13} /> Share & Distribute
          </div>

          <div style={{ display: 'flex', flexDirection: isMobile ? 'column' : 'row', gap: '10px', flexWrap: 'wrap', marginBottom: '12px' }}>
            {/* SoundCloud — only offered when the backend has credentials; a button that always 503s is worse than none */}
            {soundcloudEnabled && (
            <button
              onClick={(finalMixPreview || mediaUrls.mixedAudio) ? handleDistributeToSoundCloud : () => toast('Create a final mix first before distributing', { icon: '🎚️' })}
              disabled={!!distributing || !(finalMixPreview || mediaUrls.mixedAudio)}
              style={{
                padding: '13px 20px',
                borderRadius: '12px',
                background: (finalMixPreview || mediaUrls.mixedAudio) ? "linear-gradient(135deg, var(--studio-surface, #fbf8f1), var(--studio-accent-soft, #f0ded2))" : "var(--studio-surface, #fbf8f1)",
                border: (finalMixPreview || mediaUrls.mixedAudio) ? 'none' : "1px solid var(--studio-border, #d8d5c9)",
                color: (finalMixPreview || mediaUrls.mixedAudio) ? "var(--studio-ink, #202724)" : "var(--studio-muted, #646c64)",
                fontWeight: '700',
                fontSize: '0.88rem',
                cursor: (distributing || !(finalMixPreview || mediaUrls.mixedAudio)) ? 'not-allowed' : 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                opacity: distributing === 'soundcloud' ? 0.7 : 1,
                flex: 1,
                justifyContent: 'center',
                minHeight: '50px',
                boxShadow: "none"
              }}
            >
              {distributing === 'soundcloud' ? (
                <><Loader2 size={16} className="spin" /> Uploading...</>
              ) : (
                <><ExternalLink size={16} /> Push to SoundCloud</>
              )}
            </button>
            )}

            {/* Share Link */}
            <button
              onClick={(finalMixPreview || mediaUrls.mixedAudio) ? handleCreateShareLink : () => toast('Create a final mix first', { icon: '🎚️' })}
              disabled={!!distributing || !(finalMixPreview || mediaUrls.mixedAudio)}
              style={{
                padding: '13px 20px',
                borderRadius: '12px',
                background: (finalMixPreview || mediaUrls.mixedAudio) ? "var(--studio-surface-alt, #e4e8dc)" : "var(--studio-surface, #fbf8f1)",
                border: `1px solid ${(finalMixPreview || mediaUrls.mixedAudio) ? "var(--studio-border, #d8d5c9)" : "var(--studio-border, #d8d5c9)"}`,
                color: (finalMixPreview || mediaUrls.mixedAudio) ? "var(--studio-sage, #566954)" : "var(--studio-muted, #646c64)",
                fontWeight: '700',
                fontSize: '0.88rem',
                cursor: (distributing || !(finalMixPreview || mediaUrls.mixedAudio)) ? 'not-allowed' : 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                flex: 1,
                justifyContent: 'center',
                minHeight: '50px'
              }}
            >
              {distributing === 'share' ? (
                <><Loader2 size={16} className="spin" /> Creating...</>
              ) : (
                <><Share2 size={16} /> Get Share Link</>
              )}
            </button>
          </div>

          {/* Share Link Results */}
          {shareLink?.shareUrl && (
            <div style={{
              background: "var(--studio-surface-alt, #e4e8dc)",
              borderRadius: '10px',
              padding: '12px',
              border: "1px solid var(--studio-border, #d8d5c9)"
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px' }}>
                <input
                  type="text"
                  readOnly
                  value={shareLink.shareUrl}
                  onClick={(e) => {
                    e.target.select();
                    navigator.clipboard.writeText(shareLink.shareUrl).catch(() => {});
                  }}
                  style={{
                    flex: 1,
                    background: "var(--studio-surface, #fbf8f1)",
                    border: "1px solid var(--studio-border, #d8d5c9)",
                    borderRadius: '8px',
                    padding: '8px 12px',
                    color: "var(--studio-ink, #202724)",
                    fontSize: '0.8rem',
                    fontFamily: 'monospace'
                  }}
                />
                <button
                  onClick={() => navigator.clipboard.writeText(shareLink.shareUrl).then(() => toast.success('Copied!'))}
                  style={{
                    padding: '8px 12px',
                    borderRadius: '8px',
                    background: "var(--studio-surface, #fbf8f1)",
                    border: 'none',
                    color: "var(--studio-ink, #202724)",
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center'
                  }}
                >
                  <Copy size={14} />
                </button>
              </div>

              {/* Social Share Buttons */}
              {shareLink.socialLinks && (
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  <a
                    href={shareLink.socialLinks.twitter}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{
                      padding: '6px 14px', borderRadius: '8px',
                      background: "var(--studio-surface-alt, #e4e8dc)", border: "1px solid var(--studio-border, #d8d5c9)",
                      color: "var(--studio-sage, #566954)", fontSize: '0.75rem', fontWeight: '600',
                      textDecoration: 'none', display: 'flex', alignItems: 'center', gap: '4px'
                    }}
                  >
                    𝕏 Tweet
                  </a>
                  <a
                    href={shareLink.socialLinks.reddit}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{
                      padding: '6px 14px', borderRadius: '8px',
                      background: "var(--studio-accent-soft, #f0ded2)", border: "1px solid var(--studio-border, #d8d5c9)",
                      color: "var(--studio-danger, #9a4033)", fontSize: '0.75rem', fontWeight: '600',
                      textDecoration: 'none', display: 'flex', alignItems: 'center', gap: '4px'
                    }}
                  >
                    Reddit
                  </a>
                  <a
                    href={shareLink.socialLinks.facebook}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{
                      padding: '6px 14px', borderRadius: '8px',
                      background: "var(--studio-surface-alt, #e4e8dc)", border: "1px solid var(--studio-border, #d8d5c9)",
                      color: "var(--studio-sage, #566954)", fontSize: '0.75rem', fontWeight: '600',
                      textDecoration: 'none', display: 'flex', alignItems: 'center', gap: '4px'
                    }}
                  >
                    Facebook
                  </a>
                </div>
              )}
            </div>
          )}

          {/* SoundCloud Link */}
          {shareLink?.soundcloud && (
            <a
              href={shareLink.soundcloud}
              target="_blank"
              rel="noopener noreferrer"
              style={{
                display: 'flex', alignItems: 'center', gap: '8px',
                marginTop: '8px', padding: '8px 14px', borderRadius: '10px',
                background: "var(--studio-accent-soft, #f0ded2)", border: "1px solid var(--studio-border, #d8d5c9)",
                color: "var(--studio-danger, #9a4033)", fontSize: '0.8rem', fontWeight: '600',
                textDecoration: 'none'
              }}
            >
              <ExternalLink size={14} /> View on SoundCloud →
            </a>
          )}
          {/* No mix guidance */}
          {!(finalMixPreview || mediaUrls.mixedAudio) && (
            <div style={{ textAlign: 'center', padding: '8px', color: "var(--studio-muted, #646c64)", fontSize: '0.75rem' }}>
              Optional: create a final audio mix to unlock these distribution tools.
            </div>
          )}
        </div>

      {/* Mini Progress Bar in footer */}
      {!allComplete && (
        <div style={{
          position: 'absolute',
          bottom: 0,
          left: 0,
          right: 0,
          height: '4px',
          background: "var(--studio-surface, #fbf8f1)"
        }}>
          <div style={{
            width: `${progressPercent}%`,
            height: '100%',
            background: "linear-gradient(135deg, var(--studio-surface, #fbf8f1), var(--studio-accent-soft, #f0ded2))",
            transition: 'width 0.8s cubic-bezier(0.16, 1, 0.3, 1)'
          }} />
        </div>
      )}
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// MAIN COMPONENT
// ═══════════════════════════════════════════════════════════════════════════════

export default function StudioOrchestratorV2({
  isOpen,
  onClose,
  onCreateProject,
  onSaveToProject,
  onGoToHub = null,
  existingProject = null,
  projects = [],
  onSwitchProject = null,
  userPlan = 'Free',
  creatorMode: studioCreatorMode = 'artist',
  vocalEntry = null,
}) {
  const [recoveredCreatorMode, setRecoveredCreatorMode] = useState(null);
  const creatorMode = recoveredCreatorMode || studioCreatorMode;
  const [storageOwner] = useState(() => auth?.currentUser?.uid || null);
  const localStorage = useMemo(() => accountStorage(window.localStorage, storageOwner, () => auth?.currentUser?.uid), [storageOwner]);
  const currentMode = getCreatorMode(creatorMode);
  // 📱 Device responsiveness
  const [isMobile, setIsMobile] = useState(typeof window !== 'undefined' && window.innerWidth < 768);
  
  // ═══════════════════════════════════════════════════════════════════════════════
  // STATE MANAGEMENT
  // ═══════════════════════════════════════════════════════════════════════════════
  const [songIdea, setSongIdea] = useState(vocalEntry?.brief || existingProject?.name || '');
  const [language, setLanguage] = useState(existingProject?.language || 'English');
  const [style, setStyle] = useState(existingProject?.style || 'Modern Hip-Hop');
  const [duration, setDuration] = useState(existingProject?.duration || 120);
  const actualBeatDurationRef = useRef(null); // Stores the real beat duration (may differ from requested if truncated)
  const [bars, setBars] = useState(existingProject?.musicalBars || 16); // musical bars
  // Seconds mode by default: bar-based timing (16 bars ≈ 30s) produced loop-length
  // beats. Beats are full tracks (1:30–2:30) unless the user opts into bars.
  const [useBars, setUseBars] = useState(existingProject?.useBars ?? false); // Toggle for bar-based timing
  const [model, setModel] = useState(existingProject?.model || 'Gemini 2.5 Flash');
  const [mood, setMood] = useState(existingProject?.mood || 'Energetic'); // Beatoven-inspired
  const [structure, setStructure] = useState(existingProject?.structure || 'Full Song'); // Structure control

  const [highMusicality, setHighMusicality] = useState(true); // Udio-style musicality
  const [seed, setSeed] = useState(-1); // Riffusion/Suno-style seed (-1 for random)
  const [stemType, setStemType] = useState('Full Mix'); // Stem/Instrument isolation
  const [projectBpm, setProjectBpm] = useState(existingProject?.bpm || existingProject?.settings?.bpm || 120); // Tempo for production
  
  const [selectedAgents, setSelectedAgents] = useState(() => restoreProductionConfig(existingProject).selectedAgents);
  const productionAssetIdentityRef = useRef(new Map());
  const newProductionProjectIdRef = useRef(null);
  const generatedVocalAssetRef = useRef(null);
  const [unsavedAlternateVocal, setUnsavedAlternateVocal] = useState(null);
  const [latestRevisionPreview, setLatestRevisionPreview] = useState(null);
  const activeVocalProjectRef = useRef(null);
  activeVocalProjectRef.current = existingProject?.id || null;
  
  const [isGenerating, setIsGenerating] = useState(false);
  const [generatingSlots, setGeneratingSlots] = useState({
    lyrics: false, audio: false, visual: false, video: false
  });
  const [outputs, setOutputs] = useState({
    lyrics: null,
    audio: null,
    visual: null,
    video: null
  });

  const [mediaUrls, setMediaUrls] = useState({
    audio: null,
    image: null,
    video: null,
    vocals: null,
    lyricsVocal: null, // Unified key for lyrics+vocal
    mixedAudio: null   // Vocal + beat mixed master
  });
  // Track which AI provider generated each asset (for quality indicators)
  const [generationProviders, setGenerationProviders] = useState({});
  // A&R Grading — per-slot grades and loading states
  const [arGrades, setArGrades] = useState({ lyrics: null, audio: null, visual: null, video: null });
  const [gradingSlots, setGradingSlots] = useState({ lyrics: false, audio: false, visual: false, video: false });
  // Ref mirror so async pipeline code can read latest values
  const mediaUrlsRef = useRef(mediaUrls);
  mediaUrlsRef.current = mediaUrls;
  const mediaDurabilityRef = useRef({ audio: true, vocals: true, mixedAudio: true });
  const skipRegenerateGuard = useRef(false); // Skip the save/clear prompt when called from dialog buttons
  const handleGenerateRef = useRef(null); // Stable ref to handleGenerate for callbacks
  const handleCreateProjectRef = useRef(null); // Stable ref to handleCreateProject for callbacks
  
  const [generatingMedia, setGeneratingMedia] = useState({
    audio: false,
    image: false,
    video: false,
    vocals: false
  });
  
  const [speakingSlot, setSpeakingSlot] = useState(null);
  const [projectName, setProjectName] = useState('');
  const [showCreateProject, setShowCreateProject] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [voiceStyle, setVoiceStyle] = useState(vocalEntry?.personal ? 'cloned' : 'rapper');
  // Start with an available singing path. Personal voice remains opt-in and
  // consent-gated after the artist creates or selects their private clone.
  const [voiceSource, setVoiceSource] = useState(vocalEntry?.personal ? 'personal' : 'studio');
  const [editingVoiceSample, setEditingVoiceSample] = useState(false);
  const [vocalQuality, setVocalQuality] = useState('premium'); // 'standard' or 'premium'
  const [outputFormat, setOutputFormat] = useState('music'); // music, social, podcast, tv (Righteous Quality)
  const [rapStyle, setRapStyle] = useState('aggressive'); // Rap delivery style
  const [genre, setGenre] = useState('hip-hop'); // Music genre for vocals
  const [songStructure, setSongStructure] = useState('full'); // Song structure: single, full, extended
  const [maximizedSlot, setMaximizedSlot] = useState(null); // Track which card is maximized
  const [showVocalFullscreen, setShowVocalFullscreen] = useState(false); // Vocal audio fullscreen modal
  const [deleteVoiceTarget, setDeleteVoiceTarget] = useState(null); // Voice to confirm deletion
  const [creatingFinalMix, setCreatingFinalMix] = useState(false);
  const [finalMixPreview, setFinalMixPreview] = useState(null);
  const [mixVocalVolume, setMixVocalVolume] = useState(0.95); // Vocal-first default for final mix (0-1)
  const [mixBeatVolume, setMixBeatVolume] = useState(0.48); // Leave room for a clear lead vocal (0-1)
  const [mixPreset, setMixPreset] = useState('vocal-focus'); // Clear vocals are the primary default
  const [generatingMusicVideo, setGeneratingMusicVideo] = useState(false);
  const [musicVideoUrl, setMusicVideoUrl] = useState(null);
  const [muxRetryParams, setMuxRetryParams] = useState(null); // { videoUrl, audioUrl } — set on mux failure for retry
  const [showPreviewModal, setShowPreviewModal] = useState(false); // Preview all creations before final mix
  const [showCoverEditor, setShowCoverEditor] = useState(false); // Cover art editor overlay
  const [previewMaximized, setPreviewMaximized] = useState(false); // Min/max view toggle for preview
  const [imageHistory, setImageHistory] = useState([]); // Previous image variations for comparison
  const [showSaveConfirm, setShowSaveConfirm] = useState(false); // Save confirmation dialog
  const [distributing, setDistributing] = useState(null); // 'soundcloud' | 'share' | null
  const [shareLink, setShareLink] = useState(null); // Generated share link data
  const [backendFeatures, setBackendFeatures] = useState({ soundcloud: false });
  useEffect(() => {
    let cancelled = false;
    fetchBackendFeatures(BACKEND_URL).then((features) => { if (!cancelled) setBackendFeatures(features); });
    return () => { cancelled = true; };
  }, []);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [showExitConfirm, setShowExitConfirm] = useState(false); // Exit confirmation for unsaved work
  const exitIntentRef = useRef('close'); // 'close' | 'fresh' — what "Discard" in the exit dialog should do
  const [showRegenerateConfirm, setShowRegenerateConfirm] = useState(false); // Save/clear before re-generating
  const [isSaved, setIsSaved] = useState(!!existingProject); // Existing projects start as saved
  const [isSavingProject, setIsSavingProject] = useState(false);
  const savingProjectRef = useRef(false);
  const [quickMode, setQuickMode] = useState(() => restoreProductionConfig(existingProject).quickMode);
  const [quickGenre, setQuickGenre] = useState(() => restoreProductionConfig(existingProject).quickGenre);
  const [quickOutcome, setQuickOutcome] = useState(() => restoreProductionConfig(existingProject).quickOutcome);
  // Every save path stamps the same project configuration and reuses the same
  // take's asset identity. Saving is not a request to produce another version.
  function confirmProjectSave(save, project, agentSelection = selectedAgents) {
    const configured = withProductionConfig(project, { selectedAgents: agentSelection, quickMode, quickOutcome, quickGenre });
    const snapshot = { ...JSON.parse(currentSongSignatureRef.current || '{}'), session: { ...currentSongSessionRef.current, videoSoundtrackUrl: videoSoundtrackRef.current },
      outputs: { ...outputsRef.current }, mediaUrls: { ...(configured.mediaUrls || mediaUrlsRef.current) } };
    const savedSignature = songStateSignature(snapshot);
    return confirmCloudProjectSave(save, {
      ...configured,
      mood: snapshot.mood, musicalBars: snapshot.bars, useBars: snapshot.useBars,
      songSession: snapshot.session,
      outputs: snapshot.outputs,
      mediaUrls: snapshot.mediaUrls,
      assets: mergeProductionAssets(existingProject?.assets || [], configured.assets || [], productionAssetIdentityRef.current)
    }).then(result => { if (result) savedSongSignatureRef.current = savedSignature; return result; });
  }
  const [selectedOutputPreset, setSelectedOutputPreset] = useState('Full Song Release'); // Output format preset
  // Collapsible section state — all sections start collapsed for a clean first impression
  const [expandedSections, setExpandedSections] = useState({
    lyrics: false, audio: false, visual: false, video: false,
    vocalEngine: false, productionHub: false,
    config: false, outputPresets: false, arrangement: false, agentSelection: false,
  });
  const toggleSection = useCallback((key) => setExpandedSections(prev => ({ ...prev, [key]: !prev[key] })), []);
  const expandSection = useCallback((key) => setExpandedSections(prev => ({ ...prev, [key]: true })), []);
  const [pipelineSteps, setPipelineSteps] = useState([]); // Live progress feed
  const textProviderPaused = pipelineSteps.some(step => step.status === 'error' && step.errorMessage === TEXT_PROVIDER_PAUSE);
  const [retryingStep, setRetryingStep] = useState(null); // ID of pipeline step currently being retried
  const retryStepLock = useRef(false);
  const [recoveredProductionJob, setRecoveredProductionJob] = useState(null);
  const [pendingProductionResume, setPendingProductionResume] = useState(null);
  const productionRunStartedRef = useRef(false);
  const [isRecoveringProduction, setIsRecoveringProduction] = useState(false);
  const recoverySummary = recoveredProductionSummary(recoveredProductionJob?.steps);
  const [voiceSampleUrl, setVoiceSampleUrl] = useState(null); // URL of uploaded voice sample for cloning
  const [libraryVoiceSampleUrl, setLibraryVoiceSampleUrl] = useState(null);
  const [elevenLabsVoiceId, setElevenLabsVoiceId] = useState(localStorage.getItem('studio_elevenlabs_voice_id') || '');
  const [isUploadingSample, setIsUploadingSample] = useState(false);
  const [savedVoices, setSavedVoices] = useState([]); // List of voices saved in Firestore
  const [elVoices, setElVoices] = useState([]); // ElevenLabs professional voices
  const [loadingElVoices, setLoadingElVoices] = useState(false);
  const [voiceCatalogCheck, setVoiceCatalogCheck] = useState({ status: 'idle', ownerUid: null });
  const [voiceCatalogRefresh, setVoiceCatalogRefresh] = useState(0);
  const [referenceSongUrl, setReferenceSongUrl] = useState(null); // Reference song for tone/style matching
  const [songReferences, setSongReferences] = useState([]);
  const [personalReferenceId, setPersonalReferenceId] = useState(null);
  const [personalLyricsExcerpt, setPersonalLyricsExcerpt] = useState('');
  const [singingLibrary, setSingingLibrary] = useState({ references: [], status: 'idle', ownerUid: null });
  const shortVoiceSong = outputFormat === 'music' && voiceSource === 'personal'
    && singingLibrary.shortVoiceSongs === true
    && singingLibrary.references.some(item => item.id === personalReferenceId && item.status === 'ready');
  const [activePerformance, setActivePerformance] = useState(null);
  const [renderedMixSignature, setRenderedMixSignature] = useState('');
  const currentSongSessionRef = useRef(null);
  const videoSoundtrackRef = useRef(null);
  const currentSongSignatureRef = useRef('');
  const savedSongSignatureRef = useRef(null);
  const restoringSongRef = useRef(false);
  const [isUploadingReferenceSong, setIsUploadingReferenceSong] = useState(false);

  // ElevenLabs IVC (Instant Voice Cloning) state
  const [voiceSamples, setVoiceSamples] = useState([]); // [{name, url, base64}, ...]
  const [isCloningVoice, setIsCloningVoice] = useState(false);
  const [clonedVoiceId, setClonedVoiceId] = useState(null); // ElevenLabs voice_id from IVC
  const [voiceOwnershipConfirmed, setVoiceOwnershipConfirmed] = useState(false);
  const personalVoiceStatus = outputFormat === 'music' ? singingVoiceReadiness({
    referenceId: personalReferenceId, ...singingLibrary, currentUid: auth.currentUser?.uid,
  }) : personalVoiceReadiness({
    voiceId: clonedVoiceId, voices: elVoices, ...voiceCatalogCheck,
    currentUid: auth.currentUser?.uid,
  });
  const [showAssets, setShowAssets] = useState(false); // Optional inputs stay out of the primary song path.
  const [showProjectSwitcher, setShowProjectSwitcher] = useState(false); // Project picker overlay

  // Arrangement Editor state
  const [arrangementSections, setArrangementSections] = useState(null); // null = use defaults

  // Advanced Vocal Synthesis state
  const [vocalPitchShift, setVocalPitchShift] = useState(0); // semitones (-12 to +12)
  const [vocalSpeed, setVocalSpeed] = useState(1.0); // playback speed (0.5 to 2.0)
  const [vocalVibrato, setVocalVibrato] = useState(0); // vibrato depth (0-100)
  const [vocalExpression, setVocalExpression] = useState('neutral'); // expression preset

  // New DNA States for other agents
  const [visualDnaUrl, setVisualDnaUrl] = useState(null);
  const [audioDnaUrl, setAudioDnaUrl] = useState(null);
  const [videoDnaUrl, setVideoDnaUrl] = useState(null); // Image used for image-to-video
  const [lyricsDnaUrl, setLyricsDnaUrl] = useState(null); // Text file or PDF as reference
  const [isUploadingDna, setIsUploadingDna] = useState({ visual: false, audio: false, video: false, lyrics: false });

  
  // Industrial Strength State Preservation (Fixes closure issues in auto-triggering)
  const outputsRef = useRef(outputs);
  const pipelineStepsRef = useRef([]); // Ref mirror so finally-block reads latest pipeline steps
  const pipelineSessionIdRef = useRef(null);
  const productionJobIdRef = useRef(null);
  const productionVideoJobRef = useRef(null);
  const productionRunKeyRef = useRef(null);
  const lastSongPlanRef = useRef(existingProject?.assets?.find(asset => asset?.settings?.performancePlanId)?.settings?.performancePlanId);
  const productionJobRevisionRef = useRef(0);
  const productionJobCheckpointRef = useRef(null);
  const productionRecoveryCheckedRef = useRef(false);
  const lastAudioErrorRef = useRef(''); // Persist provider failures after transient toasts disappear
  const lastArtworkErrorRef = useRef('');
  const mountedRef = useRef(true); // Track mount state to prevent state updates after unmount
  const recognitionRef = useRef(null);
  const vocalAudioRef = useRef(null);

  // Safe getters for outputs and mediaUrls to prevent TDZ/null errors
  const safeOutputs = outputs || { lyrics: null, audio: null, visual: null, video: null };
  const safeMediaUrls = mediaUrls || { audio: null, image: null, video: null };
  const hasMixSources = Boolean(safeMediaUrls.audio && (safeMediaUrls.vocals || safeMediaUrls.lyricsVocal));

  // ESC key handler — closes topmost modal (highest z-index first)
  useEffect(() => {
    const handleEsc = (e) => {
      if (e.key !== 'Escape') return;
      if (showProjectSwitcher) { setShowProjectSwitcher(false); return; }
      if (showRegenerateConfirm) { setShowRegenerateConfirm(false); return; }
      if (showExitConfirm) { setShowExitConfirm(false); return; }
      if (showSaveConfirm) { setShowSaveConfirm(false); return; }
      if (showCreateProject) { setShowCreateProject(false); return; }
      if (showPreviewModal) { setShowPreviewModal(false); return; }
      if (maximizedSlot) { setMaximizedSlot(null); return; }
    };
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [showProjectSwitcher, showRegenerateConfirm, showExitConfirm, showSaveConfirm, showCreateProject, showPreviewModal, maximizedSlot]);

  // ═══════════════════════════════════════════════════════════════════════════════
  // HELPERS: Genre & Output Presets
  // ═══════════════════════════════════════════════════════════════════════════════
  const applyGenrePreset = useCallback((genreName) => {
    const preset = GENRE_PRESETS[genreName];
    if (!preset) return;
    setStyle(genreName);
    setProjectBpm(preset.bpm);
    setMood(preset.mood);
    setStructure(preset.structure);
    setDuration(preset.duration);

    // ── Sync vocal genre with the selected music genre ──
    // Map display genre names to the vocal genre string the backend expects
    const genreLower = genreName.toLowerCase();
    const vocalGenreMap = {
      'trap': 'trap', 'drill': 'drill', 'modern hip-hop': 'hip-hop', '90s boom bap': 'boom-bap',
      'r&b / soul': 'r&b', 'pop': 'pop', 'rock': 'rock', 'electronic / edm': 'electronic',
      'lo-fi': 'lo-fi', 'afrobeat': 'afrobeat', 'reggaeton': 'reggaeton', 'k-pop': 'k-pop',
      'j-pop': 'j-pop', 'amapiano': 'amapiano', 'phonk': 'phonk', 'dancehall': 'dancehall',
      'latin trap': 'latin-trap', 'country': 'country', 'jazz': 'jazz', 'classical': 'classical',
      'gospel': 'gospel', 'reggae': 'reggae', 'metal': 'metal', 'punk': 'punk', 'funk': 'funk',
      'disco': 'disco', 'synthwave': 'synthwave', 'indie': 'indie', 'acoustic': 'acoustic',
      'bollywood': 'bollywood', 'afro-pop': 'afro-pop', 'cumbia': 'cumbia',
      'salsa': 'salsa', 'bachata': 'bachata', 'dembow': 'dembow'
    };
    setGenre(vocalGenreMap[genreLower] || genreLower.split('/')[0].trim());

    // ── Auto-select a sensible voice style for the genre ──
    // Singing genres get a singer, rap genres get a rapper, etc.
    // Never override if user has a cloned voice active
    const singerGenres = ['r&b / soul', 'pop', 'rock', 'country', 'jazz', 'classical', 'gospel',
      'reggae', 'funk', 'disco', 'synthwave', 'indie', 'acoustic', 'bollywood', 'afro-pop',
      'cumbia', 'k-pop', 'j-pop', 'amapiano', 'afrobeat', 'electronic / edm', 'lo-fi', 'metal', 'punk'];
    const rapperGenres = ['trap', 'drill', 'modern hip-hop', '90s boom bap', 'phonk', 'latin trap'];
    const dancehallGenres = ['dancehall', 'reggaeton'];

    setVoiceStyle(prev => {
      if (prev === 'cloned') return prev; // Never override cloned voice
      const latinGenre = LATIN_SONG_GENRES.find(genre => genre.id === genreLower);
      if (latinGenre) return latinGenre.voice;
      if (singerGenres.includes(genreLower)) return 'singer';
      if (rapperGenres.includes(genreLower)) return 'rapper';
      if (dancehallGenres.includes(genreLower)) return 'singer';
      return prev;
    });
  }, []);

  const applyOutputPreset = useCallback((presetName) => {
    const preset = OUTPUT_PRESETS[presetName];
    if (!preset) return;
    setSelectedOutputPreset(presetName);
    setDuration(preset.duration);
    setStructure(preset.structure);
    setOutputFormat(preset.outputFormat);
    setUseBars(preset.useBars);
  }, []);

  // Pipeline progress helper
  const updatePipelineStep = useCallback((stepId, status, errorMessage = '') => {
    // A running, completed, or failed asset must be visible. Previously the
    // pipeline could work behind fully collapsed cards, which made generation
    // look like it never started and hid the retry controls on failure.
    const sectionForStep = {
      lyrics: 'lyrics',
      vocals: 'lyrics',
      'beat-desc': 'audio',
      'beat-audio': 'audio',
      'visual-desc': 'visual',
      image: 'visual',
      video: 'video',
      mux: 'video',
      final: 'productionHub'
    }[stepId];
    if (sectionForStep && status !== 'pending') {
      setExpandedSections(prev => ({
        ...prev,
        [sectionForStep]: true,
        ...(stepId === 'vocals' ? { vocalEngine: true } : {})
      }));
    }

    const next = pipelineStepsRef.current.map(step =>
      step.id === stepId
        ? {
            ...step,
            status,
            errorMessage: status === 'error' ? errorMessage : '',
            ...(status === 'active' ? { startTime: Date.now(), endTime: null } : {}),
            ...(status === 'done' || status === 'error' ? { endTime: Date.now() } : {})
          }
        : step
    );
    pipelineStepsRef.current = next;
    setPipelineSteps(next);
    // Persist progress outside React state. This intentionally does not block
    // the provider pipeline; checkpoints are serialized by the backend and a
    // later checkpoint always contains the complete current snapshot.
    void productionJobCheckpointRef.current?.({
      status: status === 'error' ? 'needs_attention' : 'running',
      currentStep: stepId,
      steps: next
    });
  }, []);

  // Reusable helper: mux audio into silent video, with 1 retry and toast feedback
  const autoMuxVideoWithAudio = useCallback(async (videoUrl, audioUrl, headers) => {
    const attemptMux = async () => {
      const muxController = new AbortController();
      const muxTimeout = setTimeout(() => muxController.abort(), 60000);
      const resp = await fetch(`${BACKEND_URL}/api/mux-audio-video`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          audioUrl,
          videoUrl,
          title: (songIdea || 'song').substring(0, 50)
        }),
        signal: muxController.signal
      });
      clearTimeout(muxTimeout);
      if (!resp.ok) {
        const err = await resp.json().catch(async () => {
          const txt = await resp.text().catch(() => '');
          return { error: txt || `HTTP ${resp.status}` };
        });
        throw new Error(err.error || `Mux failed (${resp.status})`);
      }
      return resp.json();
    };

    try {
      devLog('[Mux] Starting audio+video mux');
      let muxData;
      try {
        muxData = await attemptMux();
      } catch (firstErr) {
        devWarn('[Mux] First attempt failed, retrying in 3s...', firstErr.message);
        await new Promise(r => setTimeout(r, 3000));
        if (!mountedRef.current) return false; // component unmounted during retry delay
        muxData = await attemptMux();
      }

      if (muxData?.muxedVideoUrl) {
        setMediaUrls(prev => ({ ...prev, video: muxData.muxedVideoUrl }));
        mediaUrlsRef.current = { ...mediaUrlsRef.current, video: muxData.muxedVideoUrl }; // Sync ref for pipeline reads
        devLog('[Mux] Video muxed with audio successfully', { looped: muxData.videoLooped });
        setMuxRetryParams(null); // Clear retry on success
        
        // Inform user if video was looped to match audio length
        if (muxData.videoLooped) {
          toast(`Video was looped to match ${Math.round(muxData.audioDuration)}s audio (original video: ${Math.round(muxData.videoDuration)}s)`, {
            icon: '🔁',
            duration: 5000
          });
        }
        return true;
      }
      return false;
    } catch (err) {
      console.error('[Mux] All attempts failed:', err.message);
      setMuxRetryParams({ videoUrl, audioUrl });
      toast.error('Video audio sync failed. Use Retry Mux button to try again.', { duration: 8000 })
      return false;
    }
  }, [songIdea]);

  // ═══════════════════════════════════════════════════════════════════════════════
  // EFFECTS
  // ═══════════════════════════════════════════════════════════════════════════════
  
  useEffect(() => {
    const handleResize = () => setIsMobile(window.innerWidth < 768);
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  useEffect(() => {
    outputsRef.current = outputs;
  }, [outputs]);

  useEffect(() => {
    pipelineStepsRef.current = pipelineSteps;
  }, [pipelineSteps]);

  // Keep mediaUrlsRef in sync with state (belt-and-suspenders alongside manual syncs)
  useEffect(() => {
    mediaUrlsRef.current = mediaUrls;
  }, [mediaUrls]);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  // Pipeline events reveal the active result. Restoring saved text must not
  // force every panel open or undo the artist's deliberate collapse choices.

  // Reset and restore state when switching between projects
  useEffect(() => {
    // Reset all generation state on project switch
    productionRecoveryCheckedRef.current = false;
    productionJobIdRef.current = null;
    productionVideoJobRef.current = null;
    productionRunKeyRef.current = null;
    productionJobRevisionRef.current = 0;
    newProductionProjectIdRef.current = null;
    generatedVocalAssetRef.current = null;
    setUnsavedAlternateVocal(null);
    mediaDurabilityRef.current = { audio: true, vocals: true, mixedAudio: true };
    pipelineStepsRef.current = [];
    outputsRef.current = { lyrics: null, audio: null, visual: null, video: null };
    mediaUrlsRef.current = { audio: null, image: null, video: null, vocals: null, lyricsVocal: null, mixedAudio: null };
    setRecoveredProductionJob(null);
    setPendingProductionResume(null);
    setIsRecoveringProduction(false);
    setOutputs({ lyrics: null, audio: null, visual: null, video: null });
    setMediaUrls({ audio: null, image: null, video: null, vocals: null, lyricsVocal: null, mixedAudio: null });
    setGenerationProviders({});
    setMusicVideoUrl(null);
    setFinalMixPreview(null);
    setPipelineSteps([]);
    setGeneratingMedia({ audio: false, image: false, video: false, vocals: false });
    setVisualDnaUrl(null);
    setAudioDnaUrl(null);
    setVideoDnaUrl(null);
    setLyricsDnaUrl(null);
    setIsSaved(!!existingProject);
    setProjectName(existingProject?.name || '');

    // Restore project settings (useState initializers only run on first mount)
    restoringSongRef.current = true;
    const restoreTimer = setTimeout(() => {
      savedSongSignatureRef.current = currentSongSignatureRef.current;
      restoringSongRef.current = false;
    }, 0);
    const productionConfig = restoreProductionConfig(existingProject);
    setSelectedAgents(productionConfig.selectedAgents);
    setQuickMode(productionConfig.quickMode);
    setQuickOutcome(productionConfig.quickOutcome);
    setQuickGenre(productionConfig.quickGenre);
    productionAssetIdentityRef.current.clear();
    if (!Object.values(productionConfig.selectedAgents).some(Boolean)) {
      setExpandedSections(prev => ({ ...prev, agentSelection: true }));
    }
    setSongIdea(vocalEntry?.brief || existingProject?.songIdea || existingProject?.name || '');
    setLanguage(existingProject?.language || 'English');
    setStyle(existingProject?.style || 'Modern Hip-Hop');
    setDuration(existingProject?.duration || 120);
    setBars(existingProject?.musicalBars || 16);
    setUseBars(existingProject?.useBars ?? false);
    setProjectBpm(existingProject?.bpm || existingProject?.settings?.bpm || 120);
    setMood(existingProject?.mood || 'Energetic');
    setStructure(existingProject?.structure || 'Full Song');
    
    // Restore new project metadata
    setReferenceSongUrl(existingProject?.referenceSongUrl || null);
    const restoredSession = songSessionState(existingProject?.songSession || { referenceSongUrl: existingProject?.referenceSongUrl });
    setSongReferences(restoredSession.references);
    setReferenceSongUrl(restoredSession.referenceSongUrl);
    setPersonalReferenceId(restoredSession.personalReferenceId);
    setPersonalLyricsExcerpt(restoredSession.personalLyricsExcerpt);
    setVoiceSource(vocalEntry?.personal ? 'personal' : restoredSession.voiceSource);
    setVoiceSampleUrl(restoredSession.voiceSampleUrl);
    setVoiceStyle(vocalEntry?.personal ? 'cloned' : restoredSession.voiceStyle);
    setGenre(restoredSession.genre);
    setRapStyle(restoredSession.rapStyle);
    setMixPreset(restoredSession.mixPreset);
    setMixVocalVolume(restoredSession.mixVocalVolume);
    setMixBeatVolume(restoredSession.mixBeatVolume);
    setOutputFormat(vocalEntry ? 'music' : restoredSession.outputFormat);
    setActivePerformance(restoredSession.performance);
    videoSoundtrackRef.current = restoredSession.videoSoundtrackUrl;
    setRenderedMixSignature(restoredSession.renderedMixSignature);
    setSongStructure(restoredSession.songStructure);
    setArrangementSections(restoredSession.arrangementSections);
    setExpandedSections({ ...restoredSession.expandedSections,
      ...(!Object.values(productionConfig.selectedAgents).some(Boolean) ? { agentSelection: true } : {}) });
    setSelectedOutputPreset(restoredSession.selectedOutputPreset);
    setVocalQuality(existingProject?.vocalQuality || 'standard');
    setElevenLabsVoiceId(existingProject?.elevenLabsVoiceId || null);

    // Then restore from new project's assets
    if (!existingProject) return () => clearTimeout(restoreTimer);

    const { media: restoredUrls, outputs: restoredOutputs } = restoreProjectOutputs(existingProject);
    if (restoredUrls.video) setMusicVideoUrl(restoredUrls.video);

    if (Object.keys(restoredUrls).length > 0) {
      setMediaUrls(prev => ({ ...prev, ...restoredUrls }));
      devLog('[Orchestrator] Restored mediaUrls from project assets', Object.keys(restoredUrls));
    }
    if (Object.keys(restoredOutputs).length > 0) {
      setOutputs(prev => ({ ...prev, ...restoredOutputs }));
      devLog('[Orchestrator] Restored outputs from project assets', Object.keys(restoredOutputs));
    }

    // Restore voice/generation settings from vocal asset metadata
    for (const asset of [...(existingProject.assets || [])].reverse()) {
      if (!existingProject.songSession && (asset.type === 'vocal' || asset.type === 'mix') && asset.settings) {
        if (asset.settings.voiceStyle && !vocalEntry?.personal) setVoiceStyle(asset.settings.voiceStyle);
        if (asset.settings.elevenLabsVoiceId) {
          setElevenLabsVoiceId(asset.settings.elevenLabsVoiceId);
          if (asset.settings.voiceStyle === 'cloned') {
            setClonedVoiceId(asset.settings.elevenLabsVoiceId);
            setVoiceSource('personal');
          }
        }
        if (asset.settings.voiceSampleUrl) setVoiceSampleUrl(asset.settings.voiceSampleUrl);
        if (asset.settings.vocalQuality) setVocalQuality(asset.settings.vocalQuality);
        if (asset.settings.outputFormat && !vocalEntry) setOutputFormat(asset.settings.outputFormat);
        devLog('[Orchestrator] Restored voice settings from asset', asset.id);
        break; // Use most recent vocal/mix asset
      }
    }
    return () => clearTimeout(restoreTimer);
  }, [existingProject?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Personal voice library — one API call is the source of truth for the active
  // clone, the current sample, and saved voices (no direct Firestore reads).
  useEffect(() => {
    if (!isOpen || !auth.currentUser) return;
    let cancelled = false;
    const fetchVoiceLibrary = async () => {
      try {
        const headers = await getHeaders();
        if (!headers.Authorization) return;
        const response = await fetch(`${BACKEND_URL}/api/v2/voices/me`, { headers });
        if (!response.ok) throw new Error(`Voice library unavailable (${response.status})`);
        const library = await response.json();
        if (cancelled) return;
        const voices = Array.isArray(library.voices) ? library.voices : [];
        setSavedVoices(voices);
        setLibraryVoiceSampleUrl(library.voiceSampleUrl || null);
        // Load the library without attaching a sample or changing an artist's
        // current choice. New songs use an original MiniMax performer unless
        // the artist explicitly selects their personal voice.
        const personalVoiceId = library.clonedVoiceId
          || voices.find((voice) => voice.voiceId || voice.provider === 'elevenlabs-ivc')?.voiceId
          || null;
        if (personalVoiceId) {
          setClonedVoiceId(personalVoiceId);
        }
      } catch (err) {
        console.error('[Orchestrator] Error fetching voice library:', err);
      }
    };
    fetchVoiceLibrary();
    return () => { cancelled = true; };
  }, [isOpen]); // eslint-disable-line react-hooks/exhaustive-deps

  // Fetch ElevenLabs voices
  useEffect(() => {
    let cancelled = false;
    const fetchElVoices = async () => {
      const ownerUid = auth.currentUser?.uid;
      const isCurrent = () => !cancelled && auth.currentUser?.uid === ownerUid;
      setLoadingElVoices(true);
      setVoiceCatalogCheck({ status: 'checking', ownerUid });
      try {
        const headers = await getHeaders();
        const response = await fetch(`${BACKEND_URL}/api/v2/voices`, { headers });
        if (response.ok) {
          const voices = await response.json();
          if (!Array.isArray(voices)) throw new Error('Invalid voice catalog');
          if (isCurrent()) {
            setElVoices(voices);
            setVoiceCatalogCheck({ status: 'loaded', ownerUid });
          }
        } else {
          if (isCurrent()) setVoiceCatalogCheck({ status: 'error', ownerUid });
          devWarn('[Orchestrator] ElevenLabs voices unavailable (status:', response.status, ')— personal voice readiness not verified');
        }
      } catch (err) {
        if (isCurrent()) setVoiceCatalogCheck({ status: 'error', ownerUid });
        console.error('[Orchestrator] Error fetching ElevenLabs voices:', err);
      } finally {
        if (!cancelled) setLoadingElVoices(false);
      }
    };

    if (isOpen && outputFormat !== 'music') {
      fetchElVoices();
    }
    return () => { cancelled = true; };
  }, [isOpen, voiceCatalogRefresh, outputFormat]);


  // Delete a voice from ElevenLabs
  const handleDeleteVoice = async (voiceId) => {
    if (!voiceId) return;
    if (!window.confirm("Are you sure you want to delete this cloned voice? This cannot be undone.")) return;
    
    try {
      const headers = await getHeaders();
      const response = await fetch(`${BACKEND_URL}/api/v2/voices/${voiceId}`, {
         method: 'DELETE',
         headers 
      });

      if (response.ok) {
        setElVoices(prev => prev.filter(v => v.voice_id !== voiceId));
        if (clonedVoiceId === voiceId) {
          setClonedVoiceId(null);
          setVoiceSource('studio');
          setVoiceStyle('rapper');
        }
        if (elevenLabsVoiceId === voiceId) {
          setElevenLabsVoiceId('');
          localStorage.removeItem('studio_elevenlabs_voice_id');
        }
      } else {
        const err = await response.json();
        alert(`Failed to delete voice: ${err.error || 'Server error'}`);
      }
    } catch (err) {
      console.error('Error deleting voice:', err);
      alert('Network error while deleting voice');
    }
  };

  // Load User DNA / Inspiration files for persistence
  useEffect(() => {
    const fetchUserDna = async () => {
      if (!auth.currentUser || !isOpen) return;
      try {
        const userRef = doc(db, 'users', auth.currentUser?.uid);
        const userDoc = await getDoc(userRef);
        if (userDoc.exists()) {
          const userData = userDoc.data();
          if (userData.visualDnaUrl) setVisualDnaUrl(userData.visualDnaUrl);
          if (userData.audioDnaUrl) setAudioDnaUrl(userData.audioDnaUrl);
          if (userData.videoDnaUrl) setVideoDnaUrl(userData.videoDnaUrl);
          if (userData.lyricsDnaUrl) setLyricsDnaUrl(userData.lyricsDnaUrl);
          // Voice fields (voiceSampleUrl / clonedVoiceId) come from /api/v2/voices/me.
          devLog('[Orchestrator] User DNA profile loaded');
        }
      } catch (err) {
        devWarn('[Orchestrator] Failed to fetch user DNA:', err);
      }
    };

    fetchUserDna();
  }, [isOpen]);

  // Lock body scroll when orchestrator is open
  useEffect(() => {
    if (isOpen) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = 'auto';
    }
    return () => {
      document.body.style.overflow = 'auto';
    };
  }, [isOpen]);

  // Calculate duration from bars and BPM
  useEffect(() => {
    if (useBars) {
      // 4 beats per bar, 60 seconds per minute
      const calculatedDuration = Math.round((bars * 4 * 60) / projectBpm);
      setDuration(calculatedDuration);
    }
  }, [bars, projectBpm, useBars]);

  // Sync structure with bars if needed, or vice-versa
  useEffect(() => {
    if (!useBars) {
      // Beat lengths stay inside the 1:30–2:30 product window (see
      // clampBeatDuration); sections and loops use the floor.
      if (structure === 'Full Song') setDuration(120);
      else if (structure === 'Radio Edit') setDuration(150);
      else if (structure === 'Extended') setDuration(150);
      else setDuration(90);
    }
  }, [structure, useBars]);
  
  // ═══════════════════════════════════════════════════════════════════════════════
  // HELPERS
  // ═══════════════════════════════════════════════════════════════════════════════

  // Check if there's any generated content that hasn't been saved
  const hasUnsavedContent = () => {
    const hasContent = Object.values(safeOutputs).some(Boolean) || Object.values(safeMediaUrls).some(Boolean);
    return Boolean(unsavedAlternateVocal) || (hasContent && !isSaved);
  };
  
  // Handle close with unsaved work check
  const handleCloseWithCheck = () => {
    if (vocalCreationInFlightRef.current || savingProjectRef.current) {
      toast('Keep this project open while the vocal or save finishes.', { id: 'orch-save-in-progress' });
      return;
    }
    if (hasUnsavedContent()) {
      setShowExitConfirm(true);
    } else {
      onClose?.();
    }
  };
  
  const EXAMPLE_IDEAS = currentMode.ideaSuggestions || [
    "Summer love in Brooklyn",
    "Trap anthem about success", 
    "Lo-fi study beats",
    "Emotional R&B ballad"
  ];

  // Generator slot configuration (mode-aware)
  const GENERATOR_SLOTS = [
    {
      key: 'lyrics',
      title: currentMode.slotTitles.lyrics,
      subtitle: currentMode.slotSubtitles.lyrics,
      icon: Sparkles,
      color: vocalQuality === 'premium' ? "#806023" : "#566954",
      mediaType: 'audio'
    },
    { 
      key: 'audio', 
      title: currentMode.slotTitles.audio, 
      subtitle: currentMode.slotSubtitles.audio, 
      icon: Zap, 
      color: vocalQuality === 'premium' ? "#806023" : "#566954",
      mediaType: 'audio' 
    },
    { 
      key: 'visual', 
      title: currentMode.slotTitles.visual, 
      subtitle: currentMode.slotSubtitles.visual, 
      icon: ImageIcon, 
      color: "#9a4033",
      mediaType: 'image' 
    },
    { 
      key: 'video', 
      title: currentMode.slotTitles.video, 
      subtitle: currentMode.slotSubtitles.video, 
      icon: VideoIcon, 
      color: "#806023",
      mediaType: 'video' 
    }
  ];

  // Speech-to-Text
  const startListening = () => {
    if ('webkitSpeechRecognition' in window || 'SpeechRecognition' in window) {
      const SpeechReg = window.SpeechRecognition || window.webkitSpeechRecognition;
      
      if (!SpeechReg || typeof SpeechReg !== 'function') {
        toast.error('Voice recognition not supported');
        return;
      }
      
      try {
        recognitionRef.current = new SpeechReg();
        recognitionRef.current.continuous = false;
        recognitionRef.current.interimResults = true;
        
        recognitionRef.current.onresult = (event) => {
          const transcript = Array.from(event.results)
            .map(result => result[0].transcript)
            .join('');
          setSongIdea(transcript);
        };
        
        recognitionRef.current.onend = () => setIsListening(false);
        recognitionRef.current.onerror = (err) => {
          console.error('[Speech] Error:', err);
          setIsListening(false);
        };
        
        recognitionRef.current.start();
        setIsListening(true);
        toast.success('Listening...');
      } catch (err) {
        console.error('[Speech] Constructor error:', err);
        toast.error('Voice input failed');
      }
    } else {
      toast.error('Speech recognition not supported');
    }
  };

  const stopListening = () => {
    if (recognitionRef.current) {
      recognitionRef.current.stop();
    }
    setIsListening(false);
  };

  // Text-to-Speech (Browser TTS with voice style adjustments)
  const speakText = (text, slot) => {
    // 🛡️ Ensure we only speak lyrics, not the AI preamble
    let textToSpeak = text;
    if (slot === 'lyrics' || slot === 'content') {
      const { content: cleanLyrics } = splitCreativeContent(text);
      if (cleanLyrics) textToSpeak = cleanLyrics;
    }

    if (speakingSlot === slot) {
      window.speechSynthesis?.cancel();
      if (vocalAudioRef.current) {
        vocalAudioRef.current.pause();
        vocalAudioRef.current.currentTime = 0;
      }
      setSpeakingSlot(null);
      return;
    }
    
    // Check if we have AI vocals generated for this slot
    if ((slot === 'lyrics' || slot === 'vocals') && songVocalUrl) {
      try {
        if (vocalAudioRef.current) {
          vocalAudioRef.current.pause();
        }
        window.speechSynthesis?.cancel();
        
        // Safe creation of Audio element
        const vocalAudio = document.createElement('audio');
        vocalAudio.src = vocalPlaybackSrc;
        vocalAudioRef.current = vocalAudio;
        vocalAudio.play().catch(err => {
          console.error("Audio playback failed:", err);
          setSpeakingSlot(null);
          toast.error('The vocal audio could not play. Retry playback or download the take.');
        });
        vocalAudio.onended = () => setSpeakingSlot(null);
        setSpeakingSlot(slot);
        return;
      } catch (err) {
        console.error("Vocal playback error:", err);
        setSpeakingSlot(null);
        toast.error('The vocal audio could not play. Your take has not been replaced.');
        return;
      }
    }
    
    if (outputFormat === 'music') {
      toast('Create a vocal performance before previewing this song. Text readout is only available in speech mode.');
      return;
    }
    speakRoboticText(textToSpeak, slot);
  };

  // Original TTS as fallback
  const speakRoboticText = (text, slot) => {
    try {
      window.speechSynthesis.cancel();
      
      if (typeof SpeechSynthesisUtterance === 'undefined') {
        return;
      }
      
      const utterance = new SpeechSynthesisUtterance(text);
      
      // Get available voices and try to match style
      const voices = window.speechSynthesis.getVoices();
      
      // Adjust pitch and rate based on voice style
      if (voiceStyle === 'rapper' || voiceStyle === 'rapper-female') {
        utterance.rate = rapStyle === 'fast' ? 1.3 : rapStyle === 'chill' ? 0.85 : 1.0;
        utterance.pitch = voiceStyle === 'rapper-female' ? 1.2 : 0.9;
        // Try to find a matching voice
        const preferredVoice = voices.find(v => 
          voiceStyle === 'rapper-female' 
            ? (v.name.toLowerCase().includes('female') || v.name.toLowerCase().includes('zira') || v.name.toLowerCase().includes('samantha'))
            : (v.name.toLowerCase().includes('male') || v.name.toLowerCase().includes('david') || v.name.toLowerCase().includes('alex'))
        );
        if (preferredVoice) utterance.voice = preferredVoice;
      } else if (voiceStyle === 'singer' || voiceStyle === 'singer-female') {
        utterance.rate = 0.85;
        utterance.pitch = voiceStyle === 'singer-female' ? 1.3 : 1.0;
        const preferredVoice = voices.find(v => 
          voiceStyle === 'singer-female'
            ? (v.name.toLowerCase().includes('female') || v.name.toLowerCase().includes('zira'))
            : (v.name.toLowerCase().includes('male') || v.name.toLowerCase().includes('david'))
        );
        if (preferredVoice) utterance.voice = preferredVoice;
      } else if (voiceStyle === 'narrator') {
        utterance.rate = 0.9;
        utterance.pitch = 0.8;
        const preferredVoice = voices.find(v => v.name.toLowerCase().includes('david') || v.name.toLowerCase().includes('male'));
        if (preferredVoice) utterance.voice = preferredVoice;
      } else {
        utterance.rate = 0.9;
      }
      
      utterance.onend = () => setSpeakingSlot(null);
      utterance.onerror = () => setSpeakingSlot(null);
      window.speechSynthesis.speak(utterance);
      setSpeakingSlot(slot);
    } catch (err) {
      console.error('Speech synthesis error:', err);
      setSpeakingSlot(null);
    }
  };

  // Never borrow a newly signed-in user's credentials for an older session.
  const getHeaders = useCallback(async () => {
    return accountRequestHeaders(auth, storageOwner);
  }, [storageOwner]);

  const getPaidStepHeaders = useCallback(async (stepId) => {
    const headers = await getHeaders();
    if (pipelineSessionIdRef.current) headers['x-pipeline-session'] = pipelineSessionIdRef.current;
    const runId = productionJobIdRef.current || productionRunKeyRef.current || crypto.randomUUID();
    // Include the current durable job revision so duplicate submissions inside
    // one attempt collapse, while an explicit recovery attempt can run again
    // after a refunded provider failure.
    headers['Idempotency-Key'] = `production-${runId}-${stepId}-${productionJobRevisionRef.current}`;
    return headers;
  }, [getHeaders]);

  const checkpointCurrentProduction = useCallback(async (overrides = {}) => {
    const jobId = productionJobIdRef.current;
    if (!jobId) return null;
    const revision = ++productionJobRevisionRef.current;
    try {
      const headers = await getHeaders();
      if (!headers.Authorization) return null;
      const payload = {
        ...overrides,
        revision,
        steps: overrides.steps || pipelineStepsRef.current,
        snapshot: {
          outputs: outputsRef.current,
          mediaUrls: mediaUrlsRef.current,
          videoJobId: productionVideoJobRef.current,
          videoSoundtrackUrl: videoSoundtrackRef.current,
          performanceId: currentSongSessionRef.current?.renderedMixSignature === 'provider-original'
            ? currentSongSessionRef.current.performance?.id : null
        }
      };
      const result = await checkpointProductionJob(headers, jobId, payload);
      return result.job;
    } catch (error) {
      // Generation may continue during a transient checkpoint outage. Keep the
      // warning visible in development while the next checkpoint retries with
      // the complete snapshot.
      console.warn('[ProductionJobs] Checkpoint failed:', error.message);
      return null;
    }
  }, [getHeaders]);
  productionJobCheckpointRef.current = checkpointCurrentProduction;

  useEffect(() => {
    if (!isOpen) {
      productionRecoveryCheckedRef.current = false;
      productionRunStartedRef.current = false;
      setRecoveredCreatorMode(null);
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || productionRecoveryCheckedRef.current) return;
    productionRecoveryCheckedRef.current = true;
    let cancelled = false;

    const recover = async () => {
      setIsRecoveringProduction(true);
      try {
        const headers = await getHeaders();
        if (!headers.Authorization) {
          productionRecoveryCheckedRef.current = false;
          return;
        }
        const { job } = await fetchActiveProductionJob(headers);
        if (cancelled || productionRunStartedRef.current || !productionJobMatchesProject(job, existingProject?.id)) return;

        const recoverableSteps = restoreProductionSteps(job.steps, job.snapshot?.mediaUrls).map((step) => (
          step.status === 'active'
            ? {
                ...step,
                status: 'error',
                endTime: Date.now(),
                errorMessage: 'This stage was interrupted. Resume the production to continue safely.'
              }
            : step
        ));
        // Only OFFER the recovery here. Hydrating outputs/media/brief eagerly
        // meant an old unfinished run silently took over every freshly opened
        // orchestrator ("previous project won't dismount"), and "Later" only
        // hid the banner while the stale content stayed loaded. State is
        // applied in resumeRecoveredProduction, and only if the user asks.
        setRecoveredProductionJob({ ...job, steps: recoverableSteps });

        if (job.status === 'running' && recoverableSteps.some((step) => step.status === 'error')) {
          await checkpointProductionJob(headers, job.id, {
            revision: (Number(job.revision) || 0) + 1,
            status: 'needs_attention',
            currentStep: recoverableSteps.find((step) => step.status === 'error')?.id,
            steps: recoverableSteps,
            snapshot: job.snapshot,
            lastError: 'Browser session ended before the production completed.'
          });
        }
      } catch (error) {
        console.warn('[ProductionJobs] Recovery check failed:', error.message);
      } finally {
        if (!cancelled) setIsRecoveringProduction(false);
      }
    };

    void recover();
    return () => { cancelled = true; };
  }, [getHeaders, isOpen, existingProject?.id]);

  const resumeRecoveredProduction = useCallback(() => {
    const job = recoveredProductionJob;
    if (!productionJobMatchesProject(job, existingProject?.id) || isGenerating) return;
    const sameOpenRun = productionJobIdRef.current === job.id && productionRunStartedRef.current;
    productionJobIdRef.current = job.id;
    productionVideoJobRef.current = job.snapshot?.videoJobId || null;
    productionRunKeyRef.current = job.idempotencyKey;
    productionJobRevisionRef.current = Math.max(
      productionJobRevisionRef.current,
      // The recovery check may have bumped the revision to needs_attention.
      (Number(job.revision) || 0) + 1
    );
    // Hydrate the checkpointed run now that the user explicitly chose to resume.
    if (!sameOpenRun) {
      outputsRef.current = { ...(job.snapshot?.outputs || {}) };
      mediaUrlsRef.current = { ...(job.snapshot?.mediaUrls || {}) };
      const performance = recoverSongPerformance(mediaUrlsRef.current, job.snapshot?.performanceId);
      videoSoundtrackRef.current = job.snapshot?.videoSoundtrackUrl || null;
      setMusicVideoUrl(mediaUrlsRef.current.video || null);
      setFinalMixPreview(null);
      setActivePerformance(performance);
      setRenderedMixSignature(performance ? 'provider-original' : '');
    }
    pipelineStepsRef.current = job.steps;
    setOutputs(outputsRef.current);
    setMediaUrls(mediaUrlsRef.current);
    setPipelineSteps(job.steps);
    setSongIdea(job.prompt || '');
    setRecoveredCreatorMode(job.creatorMode === 'creator' ? 'creator' : 'artist');
    if (job.settings?.style) setStyle(job.settings.style);
    if (job.settings?.language) setLanguage(job.settings.language);
    if (job.settings?.duration) setDuration(job.settings.duration);
    if (job.settings?.bpm) setProjectBpm(job.settings.bpm);
    if (job.settings?.mood) setMood(job.settings.mood);
    if (job.settings?.structure) setStructure(job.settings.structure);
    if (job.settings?.outputFormat) setOutputFormat(job.settings.outputFormat);
    if (job.settings?.model) setModel(job.settings.model);
    if (job.settings?.songStructure) setSongStructure(job.settings.songStructure);
    if (typeof job.settings?.userLyrics === 'string') setPersonalLyricsExcerpt(job.settings.userLyrics);
    if (job.settings?.voiceSource) {
      setVoiceSource(job.settings.voiceSource);
      setVoiceStyle(job.settings.voiceStyle || (job.settings.voiceSource === 'personal' ? 'cloned' : 'singer'));
      setPersonalReferenceId(job.settings.personalReferenceId || null);
    }
    setPendingProductionResume(job);
  }, [isGenerating, recoveredProductionJob, existingProject?.id]);

  useEffect(() => {
    if (!isOpen || !pendingProductionResume) return;
    setPendingProductionResume(null);
    void handleGenerateRef.current?.({
      agentSelection: pendingProductionResume.agentSelection,
      includeVocals: pendingProductionResume.settings?.includeVocals !== false,
      completionMessage: 'Recovered production complete!',
      resumeJob: pendingProductionResume
    });
  }, [isOpen, pendingProductionResume]);

  // Discard an unfinished run for good. Without cancelling it on the server it
  // is re-offered (and previously re-loaded) on every orchestrator open.
  const discardRecoveredProduction = useCallback(async () => {
    const job = recoveredProductionJob;
    setRecoveredProductionJob(null);
    if (!job?.id) return;
    try {
      const headers = await getHeaders();
      if (!headers.Authorization) return;
      await checkpointProductionJob(headers, job.id, {
        revision: (Number(job.revision) || 0) + 2,
        status: 'cancelled',
        steps: job.steps,
        snapshot: job.snapshot,
        lastError: 'Discarded by the user from the orchestrator.'
      });
    } catch (error) {
      console.warn('[ProductionJobs] Could not discard recovered production:', error.message);
    }
  }, [getHeaders, recoveredProductionJob]);

  // "Start New Project" must be a real fresh start: cancel the job we are
  // offering to resume AND any run this orchestrator started but did not
  // finish, so neither can resurface as a banner in the new orchestrator.
  const startFreshProject = useCallback(async () => {
    if (vocalCreationInFlightRef.current || savingProjectRef.current) return;
    const offered = recoveredProductionJob;
    const inFlightId = productionJobIdRef.current;
    newProductionProjectIdRef.current = null;
    setUnsavedAlternateVocal(null);
    setRecoveredProductionJob(null);
    onSwitchProject?.(null);
    const targets = [];
    if (offered?.id) targets.push({ id: offered.id, revision: (Number(offered.revision) || 0) + 2, steps: offered.steps, snapshot: offered.snapshot });
    if (inFlightId && inFlightId !== offered?.id) {
      targets.push({ id: inFlightId, revision: productionJobRevisionRef.current + 2, steps: pipelineStepsRef.current, snapshot: undefined });
    }
    if (targets.length === 0) return;
    try {
      const headers = await getHeaders();
      if (!headers.Authorization) return;
      await Promise.all(targets.map((target) => checkpointProductionJob(headers, target.id, {
        revision: target.revision,
        status: 'cancelled',
        steps: target.steps,
        snapshot: target.snapshot,
        lastError: 'Cancelled: the user started a new project.'
      }).catch((error) => console.warn('[ProductionJobs] Could not cancel job on new project:', error.message))));
    } catch (error) {
      console.warn('[ProductionJobs] Could not cancel jobs on new project:', error.message);
    }
  }, [getHeaders, onSwitchProject, recoveredProductionJob]);

  // Optional A&R review. It is intentionally separate from the critical
  // generation path so a review can never delay or fail asset creation.
  const gradeGeneration = useCallback(async (slot, content, promptText) => {
    if (!content) return;
    const text = typeof content === 'string' ? content : JSON.stringify(content);
    if (text.length < 20) return;
    setGradingSlots(prev => ({ ...prev, [slot]: true }));
    try {
      const headers = await getHeaders();
      if (!headers['Authorization']) return; // silently skip if not signed in
      const res = await fetch(`${BACKEND_URL}/api/grade-generation`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          content: text.substring(0, 3000),
          contentType: slot === 'lyrics' ? 'lyrics' : slot === 'audio' ? 'beat' : slot === 'visual' ? 'visual concept' : 'video concept',
          genre: genre || 'hip-hop',
          prompt: promptText || songIdea || ''
        })
      });
      if (res.ok) {
        const grade = await res.json();
        setArGrades(prev => ({ ...prev, [slot]: grade }));
      } else {
        const errorBody = await res.json().catch(() => ({}));
        toast.error(errorBody.error || 'A&R review is unavailable right now. Your asset is safe.');
      }
    } catch (err) {
      devWarn(`[A&R] Grading failed for ${slot}:`, err);
      toast.error('A&R review is unavailable right now. Your asset is safe.');
    } finally {
      setGradingSlots(prev => ({ ...prev, [slot]: false }));
    }
  }, [getHeaders, genre, songIdea]);

  // Clear all outputs and generate fresh
  const clearAndGenerate = useCallback(() => {
    setActivePerformance(null);
    setRenderedMixSignature('');
    currentSongSessionRef.current = { ...currentSongSessionRef.current, performance: null, renderedMixSignature: '' };
    outputsRef.current = { lyrics: null, audio: null, visual: null, video: null };
    mediaUrlsRef.current = { audio: null, image: null, video: null, vocals: null, lyricsVocal: null, mixedAudio: null };
    setOutputs({ lyrics: null, audio: null, visual: null, video: null });
    setMediaUrls({ audio: null, image: null, video: null, vocals: null, lyricsVocal: null, mixedAudio: null });
    setGenerationProviders({});
    setArGrades({ lyrics: null, audio: null, visual: null, video: null });
    setMusicVideoUrl(null);
    setFinalMixPreview(null);
    setVisualDnaUrl(null);
    setAudioDnaUrl(null);
    setVideoDnaUrl(null);
    setLyricsDnaUrl(null);
    setIsSaved(false);
    setPipelineSteps([]);
    setShowRegenerateConfirm(false);
    skipRegenerateGuard.current = true;
    // Let state flush, then trigger generation via ref (always latest)
    setTimeout(() => handleGenerateRef.current?.(), 0);
  }, []);

  // Save current project then clear and generate
  const saveAndGenerate = async () => {
    const saved = await handleCreateProjectRef.current?.();
    if (!saved) return; // Never discard work after an incomplete cloud save.
    if (!mountedRef.current) {
      toast('Project saved. Continue the next generation from the saved project.', { id: 'orch-saved-new-project' });
      return;
    }
    setShowRegenerateConfirm(false);
    setShowSaveConfirm(false);
    // After saving, clear outputs for fresh generation
    setActivePerformance(null);
    setRenderedMixSignature('');
    currentSongSessionRef.current = { ...currentSongSessionRef.current, performance: null, renderedMixSignature: '' };
    outputsRef.current = { lyrics: null, audio: null, visual: null, video: null };
    mediaUrlsRef.current = { audio: null, image: null, video: null, vocals: null, lyricsVocal: null, mixedAudio: null };
    setOutputs({ lyrics: null, audio: null, visual: null, video: null });
    setMediaUrls({ audio: null, image: null, video: null, vocals: null, lyricsVocal: null, mixedAudio: null });
    setGenerationProviders({});
    setMusicVideoUrl(null);
    setFinalMixPreview(null);
    setVisualDnaUrl(null);
    setAudioDnaUrl(null);
    setVideoDnaUrl(null);
    setLyricsDnaUrl(null);
    setPipelineSteps([]);
    setIsSaved(false); // New content not yet saved — re-arm the save guard
    skipRegenerateGuard.current = true;
    setTimeout(() => handleGenerateRef.current?.(), 0);
  };

  // Main generation function
  const handleGenerate = async ({
    agentSelection: agentSelectionOverride = null,
    includeVocals = true,
    completionMessage = 'Generation complete!',
    resumeJob = null
  } = {}) => {
    // PREVENT DUPLICATE CALLS
    if (!mountedRef.current || isGenerating || savingProjectRef.current || retryStepLock.current) return;
    if (vocalCreationInFlightRef.current || unsavedAlternateVocal) {
      toast('Finish or save the current vocal take before starting another production.', { id: 'orch-pending-vocal' });
      return;
    }

    // A fresh run clears previous media. Reject unmet prerequisites before
    // clearing that work or purchasing a description/another media output.
    const requestedAgents = agentSelectionOverride || selectedAgents;
    if (editingVoiceSample && productionScope(requestedAgents, includeVocals).vocals) {
      openSongVoiceSettings();
      return;
    }
    if (!Object.values(requestedAgents).some(Boolean)) {
      toast.error('Choose at least one generator before starting.', { id: 'orch-no-generators' });
      return;
    }
    const prerequisiteError = productionPrerequisiteError(requestedAgents, resumeJob ? mediaUrlsRef.current : {});
    if (prerequisiteError) {
      toast.error(prerequisiteError, { id: 'orch-prerequisite', duration: 8000 });
      return;
    }
    // Check a requested personal vocal before purchasing the upstream beat or
    // lyrics. Artwork-only and text-only drafts do not require a voice.
    const requestedVoiceStatus = personalVoiceStatus;
    const requestedVoiceSelection = resolvePersonalVoiceSelection({
      voiceSource, voiceStyle, readiness: requestedVoiceStatus,
    });
    if ((voiceSource === 'personal' || voiceStyle === 'cloned') && productionScope(requestedAgents, includeVocals).vocals
      && !(resumeJob && mediaUrlsRef.current.vocals) && requestedVoiceSelection.blocked) {
      if (outputFormat === 'music') openSongVoiceSettings();
      else setShowAssets(true);
      toast.error(requestedVoiceStatus.detail, { id: 'orch-voice-required' });
      return;
    }

    // Track whether we're starting fresh (state was cleared)
    const suppliedLyrics = outputFormat === 'music' ? personalLyricsExcerpt.trim() : '';
    const lyricLimit = voiceSource === 'personal' && !shortVoiceSong ? 400 : 3500;
    if (suppliedLyrics.length > lyricLimit && requestedAgents.lyrics && !(resumeJob && outputsRef.current.lyrics)) {
      toast.error(`Shorten your supplied lyrics to ${lyricLimit} characters or clear them to let Studio write them.`);
      return;
    }
    const performancePlan = outputFormat === 'music' && creatorMode !== 'creator'
      ? songPerformancePlan(resumeJob?.id || crypto.randomUUID(), {
        savedId: resumeJob?.settings?.performancePlanId, previousId: resumeJob ? undefined : lastSongPlanRef.current,
      }) : null;
    if (performancePlan) lastSongPlanRef.current = performancePlan.id;
    let freshGeneration = false;

    // If there's existing unsaved content, prompt user to save or clear first
    if (resumeJob) {
      // Recovery restores the last server checkpoint before this function is
      // invoked. Preserve completed assets and only run missing stages.
      skipRegenerateGuard.current = false;
      freshGeneration = false;
    } else if (!skipRegenerateGuard.current) {
      const hasContent = Object.values(outputs).some(Boolean) ||
                         Object.values(mediaUrls).some(v => v);
      if (hasContent && !isSaved) {
        setShowRegenerateConfirm(true);
        return;
      }
      // If already saved, silently clear old outputs before generating new
      // NOTE: Do NOT clear DNA URLs — they are persistent user reference files
      if (hasContent && isSaved) {
        setActivePerformance(null);
        setRenderedMixSignature('');
        currentSongSessionRef.current = { ...currentSongSessionRef.current, performance: null, renderedMixSignature: '' };
        outputsRef.current = { lyrics: null, audio: null, visual: null, video: null };
        mediaUrlsRef.current = { audio: null, image: null, video: null, vocals: null, lyricsVocal: null, mixedAudio: null };
        setOutputs({ lyrics: null, audio: null, visual: null, video: null });
        setMediaUrls({ audio: null, image: null, video: null, vocals: null, lyricsVocal: null, mixedAudio: null });
        setMusicVideoUrl(null);
        setFinalMixPreview(null);
        setIsSaved(false);
        setPipelineSteps([]);
        freshGeneration = true;
      }
    } else {
      // Called from clearAndGenerate/saveAndGenerate — state was already cleared
      freshGeneration = true;
    }
    skipRegenerateGuard.current = false;

    devLog('[handleGenerate] Button clicked, songIdea:', songIdea);
    
    if (!songIdea.trim()) {
      toast.error(creatorMode === 'creator' ? 'Please enter a content idea' : 'Please enter a song idea', { id: 'orch-no-idea' });
      return;
    }

    // ── Auto-detect genre from prompt and apply if different ──
    const detectedGenre = detectGenreFromPrompt(songIdea);
    if (detectedGenre && detectedGenre !== style) {
      applyGenrePreset(detectedGenre);
      setQuickGenre(detectedGenre);
      toast(`Genre auto-set to ${detectedGenre} based on your prompt`, {
        icon: '🎵',
        duration: 4000,
        style: { borderLeft: "4px solid var(--studio-border, #d8d5c9)" }
      });
    }
    
    const currentSelectedAgents = requestedAgents;
    const requestedScope = productionScope(currentSelectedAgents, includeVocals);
    const coherentSongRun = outputFormat === 'music' && requestedScope.finalMix
      && (shortVoiceSong || (voiceSource !== 'personal' && voiceStyle !== 'cloned'));
    
    const activeSlots = Object.entries(currentSelectedAgents).filter(([, v]) => v);
    devLog('[handleGenerate] Final activeSlots:', activeSlots);
    
    setIsGenerating(true);
    productionRunStartedRef.current = true;
    if (!resumeJob) productionVideoJobRef.current = null;
    setRecoveredProductionJob(null);
    toast.loading('Generating content...', { id: 'gen-all' });

    // Declare outside try so finally block can close it
    let eventSource = null;
    let textProviderBlocked = false;
    let invalidLyrics = false;
    const pipelinePromises = { beatAudio: null, image: null, videoDescription: null };

    // Build pipeline steps based on active slots
    const steps = resumeJob?.steps?.length
      ? resumeJob.steps.map((step) => step.status === 'done'
          ? step
          : { ...step, status: 'pending', errorMessage: '', startTime: null, endTime: null })
      : [];
    if (!resumeJob) {
      if (currentSelectedAgents.lyrics) steps.push({ id: 'lyrics', label: 'Writing lyrics', status: 'pending', startTime: null, endTime: null });
      if (currentSelectedAgents.audio && !coherentSongRun) steps.push({ id: 'beat-desc', label: 'Composing beat description', status: 'pending', startTime: null, endTime: null });
      if (currentSelectedAgents.visual) steps.push({ id: 'visual-desc', label: 'Designing album art concept', status: 'pending', startTime: null, endTime: null });
      if (currentSelectedAgents.audio && !coherentSongRun) steps.push({ id: 'beat-audio', label: 'Generating beat audio', status: 'pending', startTime: null, endTime: null });
      if (currentSelectedAgents.visual) steps.push({ id: 'image', label: 'Creating album artwork', status: 'pending', startTime: null, endTime: null });
      // Vocals run whenever lyrics will exist (slot selected OR lyrics already present from a prior run)
      if (requestedScope.vocals) steps.push({ id: 'vocals', label: coherentSongRun ? 'Creating song — vocals and matching beat' : 'Creating vocal performance', status: 'pending', startTime: null, endTime: null });
      if (currentSelectedAgents.video) steps.push({ id: 'video', label: 'Producing music video', status: 'pending', startTime: null, endTime: null });
      if (currentSelectedAgents.video && currentSelectedAgents.audio) steps.push({ id: 'mux', label: 'Syncing audio to video', status: 'pending', startTime: null, endTime: null });
      if (requestedScope.finalMix) steps.push({ id: 'final', label: 'Creating final mix', status: 'pending', startTime: null, endTime: null });
    }
    if (coherentSongRun) {
      // Old checkpoints may contain the redundant beat stages. The coherent
      // music request supplies that audio; keep only the relevant stages.
      for (let i = steps.length - 1; i >= 0; i--) {
        if (['beat-desc', 'beat-audio'].includes(steps[i].id)) steps.splice(i, 1);
      }
    }
    pipelineStepsRef.current = steps;
    setPipelineSteps(steps);
    
    try {
      const headers = await getHeaders();

      if (resumeJob?.id) {
        productionJobIdRef.current = resumeJob.id;
        await checkpointProductionJob(headers, resumeJob.id, {
          revision: ++productionJobRevisionRef.current,
          status: 'running',
          incrementAttempt: true,
          currentStep: steps.find((step) => step.status !== 'done')?.id || steps[0]?.id,
          steps,
          snapshot: { ...resumeJob.snapshot, outputs: outputsRef.current, mediaUrls: mediaUrlsRef.current }
        });
      } else if (headers.Authorization) {
        productionRunKeyRef.current = crypto.randomUUID();
        const result = await createProductionJob(headers, {
          idempotencyKey: productionRunKeyRef.current,
          prompt: songIdea,
          projectId: existingProject?.id || null,
          creatorMode,
          agentSelection: currentSelectedAgents,
          settings: {
            style,
            language,
            duration,
            bpm: projectBpm,
            mood,
            structure,
            outputFormat,
            includeVocals,
            voiceSource,
            voiceStyle,
            personalReferenceId,
            songStructure,
            model,
            performancePlanId: performancePlan?.id,
            userLyrics: suppliedLyrics
          },
          steps,
          snapshot: { outputs: outputsRef.current, mediaUrls: mediaUrlsRef.current }
        });
        productionJobIdRef.current = result.job.id;
        productionJobRevisionRef.current = Number(result.job.revision) || 0;
      } else if (includeVocals) {
        throw new Error('Sign in to start a recoverable full-song production.');
      }
      
      // SSE pipeline session for real-time progress from backend
      const pipelineSessionId = crypto.randomUUID();
      pipelineSessionIdRef.current = pipelineSessionId;
      headers['x-pipeline-session'] = pipelineSessionId;
      try {
        eventSource = new EventSource(`${BACKEND_URL}/api/pipeline-events/${pipelineSessionId}`);
        eventSource.addEventListener('step', (e) => {
          try {
            const { step, status } = JSON.parse(e.data);
            const musicalLabel = step === 'vocals' ? musicalStageLabel(status) : null;
            if (musicalLabel) {
              setPipelineSteps(prev => prev.map(s => s.id === step ? { ...s, label: musicalLabel } : s));
              toast.loading(musicalLabel, { id: 'gen-vocals' });
            }
            // Update pipeline step label with backend progress info
            if (status.startsWith('suno-poll-')) {
              const pollNum = parseInt(status.split('-')[2]);
              setPipelineSteps(prev => prev.map(s =>
                s.id === step ? { ...s, label: `Recording AI vocals (${pollNum * 3}s)...` } : s
              ));
            }
          } catch { /* ignore parse errors */ }
        });
      } catch { /* SSE optional — pipeline works without it */ }
      
      const modelId = model === 'Gemini 2.5 Pro' ? 'gemini-2.5-pro' :
                    model === 'Gemini 2.5 Flash Lite' ? 'gemini-2.5-flash-lite' : 'gemini-2.5-flash';

      // Track promises for pipeline sequencing (must be declared before generateForSlot uses it)
      // Helper to generate a single slot (used for sequencing or parallel)
      const generateForSlot = async (slot, agentId, contextLyrics = '') => {
        const agent = AGENTS.find(a => a.id === agentId);
        if (!agent) return null;

        setGeneratingSlots(prev => ({ ...prev, [slot]: true }));
        const slotConfig = GENERATOR_SLOTS.find(s => s.key === slot);
        // Update pipeline step
        const stepId = slot === 'audio' ? 'beat-desc' : slot === 'visual' ? 'visual-desc' : slot;
        updatePipelineStep(stepId, 'active');
        
        const isCreatorMode = creatorMode === 'creator';
        const writingSongLyrics = slot === 'lyrics' && !isCreatorMode;
        
        const systemPrompt = isCreatorMode
          ? `You are ${agent.name}, an elite ${agent.category} specialist for content creators, influencers, and digital marketers.
        Your mission: create ${currentMode.outputLabels[slot] || 'content'} for a ${style} project about "${songIdea}" in ${language} that is platform-optimized and engagement-driven.
        Output Format: ${outputFormat || 'social media content'} — tailor all output for maximum reach on YouTube, TikTok, Instagram, and podcasts.
        ${contextLyrics ? `SCRIPT/CONCEPT CONTEXT — use this for tone, pacing, and thematic consistency:\n"${String(contextLyrics).substring(0, 1500)}"` : ''}
        ${slot === 'lyrics' ? `SCRIPTWRITER INSTRUCTIONS:
Write a compelling script with clear structure: [Hook], [Intro], [Section 1], [Section 2], [CTA], [Outro].
FORMAT: ${songStructure === 'single' ? 'SHORT-FORM — 30-60 second script (TikTok/Reel/Short)' : songStructure === 'extended' ? 'LONG-FORM — 8-15 minute YouTube video script with chapters' : 'STANDARD — 3-5 minute video script or podcast segment'}
REQUIREMENTS:
- The HOOK must grab attention in the first 3 seconds — pattern interrupt, bold claim, or question
- Structure for audience retention: open loops, cliffhangers, value stacking
- Include platform-specific cues: [B-Roll], [Cut to screen], [Text overlay], [Sound effect], [Transition]
- Write in a conversational, authentic tone that builds parasocial connection
- Include a clear Call-to-Action (subscribe, comment, share, link in bio)
- Match the style and energy of top creators in the ${style} niche
- NO filler, NO generic advice — ONLY the script with section labels` : ''}
        ${slot === 'audio' ? `AUDIO INSTRUCTIONS:
Describe background music or sound design (${useBars ? bars + ' bars' : duration + ' seconds'}, BPM: ${projectBpm}).
REQUIREMENTS:
- Describe mood-appropriate background music, intro jingles, or sound effects
- Specify energy levels: chill for podcasts, upbeat for vlogs, dramatic for storytelling
- Reference sonic aesthetics: lo-fi for study content, cinematic for docs, upbeat pop for lifestyle
- Keep under 60 words for maximum AI audio model compatibility
- Think: what audio would Casey Neistat, MrBeast, or Joe Rogan use?` : ''}
        ${slot === 'visual' ? `Describe a scroll-stopping visual concept: bold colors, clean typography, expressive faces, and platform-optimized composition.
This visual identity will be used for thumbnails, social graphics, and brand assets — every visual must be cohesive and on-brand.
Think top-tier YouTube thumbnails: high contrast, emotional expressions, bold text overlays, professional yet eye-catching.` : ''}
        ${slot === 'video' ? `Write a short-form video storyboard optimized for Reels/Shorts/TikTok: fast cuts, bold hooks, dynamic transitions, trending formats.
CRITICAL: The video must grab attention in under 2 seconds. Use jump cuts, text overlays, and pacing that matches platform algorithms.
Include: camera angles, text overlays, transition types, music cues, and engagement hooks (comments bait, share triggers).` : ''}`
          : `You are ${agent.name}, an experienced ${agent.category} specialist building a release-focused creative foundation.
        Your mission: create content for a ${style} track about "${songIdea}" in ${language} that is indistinguishable from a major-label release.
        Output Format: ${outputFormat || 'music'} — tailor all output to match ${outputFormat} broadcast/distribution standards.
        ${contextLyrics ? `LYRICS CONTEXT — use these to match the emotional arc, tempo, and vibe:\n"${String(contextLyrics).substring(0, 1500)}"` : ''}
        ${slot === 'audio' ? `BEAT DNA AGENT INSTRUCTIONS:
      Describe a cohesive, release-focused beat concept (${useBars ? bars + ' bars' : duration + ' seconds'}, BPM: ${projectBpm}).
REQUIREMENTS:
- Reference specific production techniques: drum patterns, bass type, synth textures, FX
- Name the sonic palette: what instruments, what key, what mood progression
- Describe the arrangement arc: how the beat builds from intro through drops
- Use producer-level terminology (808 glides, sidechain, hi-hat rolls, vocal chops, etc.)
- Keep under 60 words for maximum AI audio model compatibility
- Think: what would Metro Boomin, Pharrell, or Max Martin describe for this track?` : ''}
        ${slot === 'visual' ? `Describe a striking, iconic visual concept with specific direction: color palette, composition, mood lighting, cultural aesthetic, wardrobe, and setting.
This visual identity will be used for BOTH the album cover art AND the music video — every visual asset must share the same look, color grading, aesthetic, locations, and style.
Think major-label art direction: the album cover and every video frame should feel like they belong to the same world.` : ''}
        ${slot === 'video' ? `Write a cinematic music video storyboard with precise scene descriptions, camera movements, lighting, wardrobe, locations, and narrative arc. Think Hype Williams or Dave Meyers visual storytelling.
CRITICAL: The video MUST share the exact same visual identity as the album cover art — same color palette, same lighting style, same wardrobe, same mood, same locations, same aesthetic.
${contextLyrics && typeof contextLyrics === 'string' && contextLyrics.includes('VISUAL IDENTITY:') ? '' : ''}` : ''}`;
        
        devLog(`[handleGenerate] Starting generation for ${slot} with agent:`, agent.name);
        
        try {
          const genController = new AbortController();
          const genTimeout = setTimeout(() => genController.abort(), 90000);
          const response = await fetch(`${BACKEND_URL}/api/generate`, {
            method: 'POST',
            headers,
            body: JSON.stringify(slot === 'visual' ? artworkDirectionRequest(songIdea, {
              language, model: modelId, referenceUrl: visualDnaUrl, context: contextLyrics
            }) : {
              prompt: writingSongLyrics ? songIdea : `Create ${slotConfig.title.toLowerCase()} content for: "${songIdea}"`,
              systemInstruction: writingSongLyrics ? lyricWritingInstruction({
                genre: style, language, bpm: projectBpm, performance: performancePlan?.lyrics,
                arrangement: voiceSource === 'personal' && includeVocals && !shortVoiceSong
                  ? 'Write one complete short verse and hook using at most 400 characters, including section labels.'
                  : songLyricStructure(duration, songStructure),
              }) : systemPrompt,
              model: modelId,
              duration: duration,
              language: language,
              referenceUrl: slot === 'lyrics' ? lyricsDnaUrl : 
                            slot === 'audio' ? audioDnaUrl :
                            slot === 'visual' ? visualDnaUrl :
                            slot === 'video' ? videoDnaUrl : null
            }),
            signal: genController.signal
          });
          clearTimeout(genTimeout);
          
          if (response.ok) {
            const data = await response.json();
            if (writingSongLyrics) {
              const lyrics = readGeneratedLyrics(data.output);
              if (!lyrics) {
                invalidLyrics = true;
                updatePipelineStep('lyrics', 'error', LYRIC_FORMAT_ERROR);
                return null;
              }
              data.output = lyrics;
            }
            outputsRef.current = { ...outputsRef.current, [slot]: data.output };
            setOutputs(outputsRef.current);
            setGeneratingSlots(prev => ({ ...prev, [slot]: false }));
            devLog(`[handleGenerate] ${slot} generated successfully`);
            // Track analytics event
            Analytics.contentGenerated(agentId, slot);
            updatePipelineStep(stepId, slot === 'video' ? 'pending' : 'done');
            
            // Track media generation promises so we can sequence the pipeline
            if (slot === 'audio') {
              if (coherentSongRun) {
                // The music model will create the master and both matched stems
                // in one pass after lyrics are ready. Do not spend on a separate
                // beat that the singer cannot follow.
                devLog('[Pipeline] Beat direction ready; coherent song generation will render the audio');
              } else {
                // Beat description ready → queue beat audio generation (starts immediately)
                updatePipelineStep('beat-audio', 'active');
                pipelinePromises.beatAudio = handleGenerateAudio(data.output)
                  .then((generated) => updatePipelineStep(
                    'beat-audio',
                    generated ? 'done' : 'error',
                    generated ? '' : (lastAudioErrorRef.current || 'Premium beat audio was not created. No credits were charged.')
                  ))
                  .catch((err) => {
                    updatePipelineStep('beat-audio', 'error', err?.message || 'Premium beat audio was not created.');
                    toast.error(`Beat generation failed: ${err?.message || 'Unknown error'}`, { id: 'orch-beat-audio-fail' });
                  });
              }
            } else if (slot === 'visual') {
              updatePipelineStep('image', 'active');
              pipelinePromises.image = handleGenerateImage(data.output, { brief: songIdea, lyrics: contextLyrics, video: '' })
                .then((imageCreated) => {
                  updatePipelineStep(
                    'image',
                    imageCreated ? 'done' : 'error',
                    imageCreated ? '' : lastArtworkErrorRef.current || 'Album artwork was not created.'
                  );
                })
                .catch((err) => {
                  updatePipelineStep('image', 'error');
                  toast.error(`Image generation failed: ${err?.message || 'Unknown error'}`, { id: 'orch-image-fail' });
                });
            } else if (slot === 'video') {
              // Save video description for later — video gen needs mixed audio first
              pipelinePromises.videoDescription = data.output;
            }
            // NOTE: lyrics→vocals is handled AFTER beat completes (see pipeline sequencing below)
            return data.output;
          } else {
            const errorText = await response.text();
            let errorMessage = `Request failed (${response.status})`;
            try {
              const errorPayload = JSON.parse(errorText);
              if (errorPayload.code === 'TEXT_PROVIDER_BILLING_UNAVAILABLE') {
                const firstFailure = !textProviderBlocked;
                textProviderBlocked = true;
                setGeneratingSlots(prev => ({ ...prev, [slot]: false }));
                updatePipelineStep(stepId, firstFailure ? 'error' : 'pending', TEXT_PROVIDER_PAUSE);
                return null;
              }
              errorMessage = errorPayload.message || errorPayload.details || errorPayload.error || errorMessage;
            } catch {
              if (errorText.trim()) errorMessage = errorText.trim();
            }
            console.error(`[handleGenerate] ${slot} failed:`, response.status, errorText);
            setGeneratingSlots(prev => ({ ...prev, [slot]: false }));
            updatePipelineStep(stepId, 'error', errorMessage);
            const actionMessage = response.status === 401
              ? 'Sign in again to continue.'
              : response.status === 403
                ? errorMessage
                : errorMessage;
            toast.error(`Agent ${agent.name}: ${actionMessage}`, { id: `orch-agent-${slot}`, icon: '❌' });
            return null;
          }
        } catch (err) {
          console.error(`Error generating ${slot}:`, err);
          setGeneratingSlots(prev => ({ ...prev, [slot]: false }));
          updatePipelineStep(stepId, 'error', err?.message || 'The request could not finish. Retry this step; completed takes are kept.');
          toast.error(`Connection Error: ${slot} generation failed.`, { id: `orch-conn-${slot}`, icon: '📡' });
          return null;
        }
      };

      // RUN SEQUENTIALLY: Lyrics first to provide context for other agents
      const lyricsSlot = activeSlots.find(([s]) => s === 'lyrics');
      let lyricsResult = '';
      
      if (lyricsSlot) {
        // A recovered lyric checkpoint is authoritative even if the later
        // vocal stage never started. Reusing it avoids paying for the same
        // writing stage twice after a refresh.
        if (suppliedLyrics && !(resumeJob && outputsRef.current.lyrics)) {
          lyricsResult = suppliedLyrics;
          outputsRef.current = { ...outputsRef.current, lyrics: lyricsResult };
          setOutputs(prev => ({ ...prev, lyrics: lyricsResult }));
          updatePipelineStep('lyrics', 'done', 'Using the lyrics you supplied');
        } else if (!freshGeneration && outputs.lyrics) {
          lyricsResult = outputs.lyrics;
          updatePipelineStep('lyrics', 'done');
          devLog('[Orchestrator] Skipping lyrics — already generated');
        } else {
          lyricsResult = await generateForSlot(lyricsSlot[0], lyricsSlot[1]);
        }
      } else if (!freshGeneration && existingProject?.assets) {
        // Look for existing lyrics in the project to provide context for other agents
        const lyricsAsset = existingProject.assets.find(a => 
          a.type === 'lyrics' || 
          a.id?.includes('lyrics') || 
          a.agent?.toLowerCase().includes('ghost')
        );
        if (lyricsAsset) {
          lyricsResult = lyricsAsset.content || lyricsAsset.snippet || '';
          devLog('[Orchestrator] Found existing project lyrics for context');
        }
      }
      
      if (textProviderBlocked) throw new Error(TEXT_PROVIDER_PAUSE);
      if (invalidLyrics) throw new Error(LYRIC_FORMAT_ERROR);

      // Skip slots that already have generated output + media (only for incremental runs, not fresh)
      const hasMedia = (slot) => {
        if (freshGeneration) return false; // Always regenerate on fresh generation
        if (slot === 'audio') return mediaUrls.audio;
        if (slot === 'visual') return mediaUrls.image;
        if (slot === 'video') return mediaUrls.video;
        if (slot === 'lyrics') return mediaUrls.vocals || mediaUrls.lyricsVocal;
        return false;
      };

      // ═══ VISUAL-FIRST PIPELINE ═══
      // Generate visual BEFORE video so they share the same visual identity.
      // Audio can run in parallel with visual. Video description runs after visual.
      const otherSlots = activeSlots.filter(([s]) => s !== 'lyrics');
      const videoSlot = otherSlots.find(([s]) => s === 'video');
      const parallelSlots = otherSlots.filter(([s]) => s !== 'video' && !(coherentSongRun && s === 'audio'));
      if (coherentSongRun && !outputsRef.current.audio) {
        const direction = songDirectionBrief({ idea: songIdea, genre: style, bpm: projectBpm, language, duration });
        outputsRef.current = { ...outputsRef.current, audio: direction };
        setOutputs(prev => ({ ...prev, audio: direction }));
      }

      // Rehydrate completed descriptions and restart only their missing media
      // stages. Provider outputs saved in the durable checkpoint are reused.
      if (resumeJob && outputs.audio && !coherentSongRun) {
        updatePipelineStep('beat-desc', 'done');
        if (mediaUrlsRef.current.audio) {
          updatePipelineStep('beat-audio', 'done');
        } else {
          updatePipelineStep('beat-audio', 'active');
          pipelinePromises.beatAudio = handleGenerateAudio(outputs.audio)
            .then((generated) => updatePipelineStep(
              'beat-audio',
              generated ? 'done' : 'error',
              generated ? '' : (lastAudioErrorRef.current || 'Premium beat audio was not created.')
            ))
            .catch((error) => updatePipelineStep('beat-audio', 'error', error?.message || 'Premium beat audio was not created.'));
        }
      }
      if (resumeJob && outputs.visual) {
        updatePipelineStep('visual-desc', 'done');
        if (mediaUrlsRef.current.image) {
          updatePipelineStep('image', 'done');
        } else {
          updatePipelineStep('image', 'active');
          pipelinePromises.image = handleGenerateImage(outputs.visual, { brief: songIdea, lyrics: outputs.lyrics || '', video: outputs.video || '' })
            .then((generated) => updatePipelineStep('image', generated ? 'done' : 'error', generated ? '' : lastArtworkErrorRef.current))
            .catch((error) => updatePipelineStep('image', 'error', error?.message || 'Album artwork was not created.'));
        }
      }
      if (resumeJob && outputs.video) {
        pipelinePromises.videoDescription = outputs.video;
      }

      // Filter out slots that already have content (incremental runs)
      const parallelToGenerate = parallelSlots.filter(([slot]) => {
        if (resumeJob && outputs[slot]) return false;
        if (outputs[slot] && hasMedia(slot)) {
          devLog(`[Orchestrator] Skipping ${slot} — already generated`);
          return false;
        }
        return true;
      });

      // Run audio + visual in parallel (tolerant — one failure doesn't kill the other)
      const parallelResults = await Promise.allSettled(parallelToGenerate.map(([slot, agentId]) => generateForSlot(slot, agentId, lyricsResult)));
      if (textProviderBlocked) throw new Error(TEXT_PROVIDER_PAUSE);
      const failedSlots = parallelResults
        .map((r, i) => r.status === 'rejected' ? parallelToGenerate[i][0] : null)
        .filter(Boolean);
      if (failedSlots.length > 0) {
        toast.error(`Failed to generate: ${failedSlots.join(', ')}. Other slots continued.`, { duration: 5000 });
      }

      // Now generate video description WITH the visual description as context
      // so the video storyboard matches the album art aesthetic
      if (videoSlot && !pipelinePromises.videoDescription && !(outputs.video && hasMedia('video'))) {
        const visualDesc = outputsRef.current.visual || outputs.visual || '';
        const videoContext = lyricsResult
          ? `${lyricsResult}\n\nVISUAL IDENTITY (album cover & video MUST match this look):\n${visualDesc.substring(0, 600)}`
          : (visualDesc ? `VISUAL IDENTITY (album cover & video MUST match this look):\n${visualDesc.substring(0, 600)}` : '');
        await generateForSlot(videoSlot[0], videoSlot[1], videoContext);
        if (textProviderBlocked) throw new Error(TEXT_PROVIDER_PAUSE);
      }

      // ═══════════════════════════════════════════════════════════
      // PIPELINE SEQUENCING: vocals wait for beat, video waits for mix
      // ═══════════════════════════════════════════════════════════

      // Wait for beat audio to finish (if it was queued)
      if (pipelinePromises.beatAudio) {
        await pipelinePromises.beatAudio;
        devLog('[Pipeline] Beat audio ready, proceeding to vocals');
      }

      // Generate vocals AFTER beat is ready (DRY vocals — mixing happens next).
      // HARDENED: vocals auto-generate whenever the record has ANY lyrics content
      // (freshly generated this run, from a prior run, or from an existing project) —
      // not just when the lyrics slot was explicitly selected. Pure instrumentals
      // (no lyrics anywhere) still stay instrumental. Uses mediaUrlsRef to avoid
      // reading a stale mediaUrls closure that could skip vocals incorrectly.
      const lyricsForVocals = currentRunLyrics(freshGeneration, lyricsResult, outputsRef.current.lyrics, outputs.lyrics);
      const alreadyHasVocals = !!(mediaUrlsRef.current.vocals || mediaUrlsRef.current.lyricsVocal);
      const pipelineBeatReady = !!mediaUrlsRef.current.audio;
      if (requestedScope.vocals && !alreadyHasVocals && !String(lyricsForVocals || '').trim()) {
        devLog('[Pipeline] Vocals waiting for lyrics');
      } else if (requestedScope.finalMix && lyricsForVocals && !pipelineBeatReady && !coherentSongRun) {
        // Keep dependent generation honest: an unaligned vocal take is not a
        // successful Full Package result. Preserve the lyrics/artwork and let
        // the user retry the failed beat before spending on dependent stages.
        devWarn('[Pipeline] Skipping vocals because the beat prerequisite is unavailable');
      } else if (requestedScope.vocals && lyricsForVocals && (freshGeneration || !alreadyHasVocals)) {
        devLog('[Pipeline] Starting vocal generation with beat URL for mixing');
        updatePipelineStep('vocals', 'active');
        const vocalCreated = await handleGenerateVocals(lyricsForVocals, { useCheckpointKey: true, performancePlan });
        // Mark done only if vocals were actually produced (handleGenerateVocals returns early on auth fail)
        if (vocalCreated && (mediaUrlsRef.current.vocals || mediaUrlsRef.current.lyricsVocal) && mediaDurabilityRef.current.vocals !== false) {
          updatePipelineStep('vocals', 'done');
        } else if (!vocalCreated) {
          updatePipelineStep('vocals', 'error', lastAudioErrorRef.current || 'The new vocal take did not finish. Retry vocals before continuing.');
        } else if (mediaUrlsRef.current.vocals || mediaUrlsRef.current.lyricsVocal) {
          updatePipelineStep('vocals', 'error', 'The vocal was created but could not be saved to cloud storage. Download it now, then retry cloud save.');
        } else {
          updatePipelineStep('vocals', 'error');
        }
        devLog('[Pipeline] Vocals complete (dry)');
        if (!vocalCreated) throw new Error(lastAudioErrorRef.current || 'The new vocal take did not finish. Existing audio was preserved.');
      }

      // ═══ FINAL MIX CHECK ═══
      // If vocals were already mixed with beat during generation, skip the separate mix step (saves 10 credits).
      // Only call handleCreateFinalMix if we have both tracks but no mixedAudio yet.
      const hasVocals = !!(mediaUrlsRef.current.vocals || mediaUrlsRef.current.lyricsVocal);
      const hasBeat = !!mediaUrlsRef.current.audio;
      if (requestedScope.finalMix && hasVocals && hasBeat && !mediaUrlsRef.current.mixedAudio) {
        updatePipelineStep('final', 'active');
        try {
          await handleCreateFinalMix();
          updatePipelineStep('final', mediaUrlsRef.current.mixedAudio ? 'done' : 'error');
          devLog('[Pipeline] Final mix (vocal+beat) created via separate endpoint');
        } catch (mixErr) {
          devWarn('[Pipeline] Final mix failed:', mixErr);
          updatePipelineStep('final', 'error', 'The final mix could not finish. Retry the mix before rendering the music video.');
        }
      } else if (requestedScope.finalMix && mediaUrlsRef.current.mixedAudio) {
        updatePipelineStep('final', 'done');
        devLog('[Pipeline] Vocals already mixed with beat during generation — skipping separate mix step');
      }

      // Make the song available in the project before waiting on a long visual render.
      if (requestedScope.finalMix && currentSelectedAgents.video && mediaUrlsRef.current.mixedAudio
        && hasVocals && mediaDurabilityRef.current.vocals !== false) {
        if (await handleCreateProjectRef.current?.({ automatic: true, agentSelection: currentSelectedAgents })) {
          await checkpointCurrentProduction({ status: 'running', currentStep: 'video' });
        }
      }

      // Wait for image to finish
      if (pipelinePromises.image) {
        await pipelinePromises.image;
      }

      // A vocal package must use its completed song as the video soundtrack.
      const soundtrack = packageSoundtrack(mediaUrlsRef.current, requestedScope.finalMix);
      if (pipelinePromises.videoDescription && !mediaUrlsRef.current.video) {
        if (soundtrack) {
          updatePipelineStep('video', 'active');
          const videoResult = await handleGenerateVideo(pipelinePromises.videoDescription, { packageAudio: soundtrack });
          updatePipelineStep('video', videoResult?.ok ? 'done' : 'error',
            videoResult?.error || (videoResult?.ok ? '' : 'Video was not created. Review the video card and retry.'));
          if (videoResult?.ok && requestedScope.mux) updatePipelineStep('mux', 'done');
        } else if (requestedScope.finalMix && hasBeat && hasVocals) {
          updatePipelineStep('final', 'error', 'The final mix could not finish. Retry the mix before rendering the music video.');
        }
      }

      // AUTO-MUX: Combine video with mixed audio (vocal+beat) to produce final video with full soundtrack
      // Read from ref to get latest state (closure mediaUrls may be stale after async ops)
      const muxVideoUrl = mediaUrlsRef.current.video;
      const muxStillNeeded = pipelineStepsRef.current.some(step => step.id === 'mux' && step.status !== 'done');
      if (requestedScope.mux && muxStillNeeded && muxVideoUrl && soundtrack) {
        updatePipelineStep('mux', 'active');
        const muxSuccess = await autoMuxVideoWithAudio(muxVideoUrl, soundtrack, headers);
        updatePipelineStep('mux', muxSuccess ? 'done' : 'error');
      }
      
      toast.dismiss('gen-all');
      let vocalProjectSaved = false;
      if (requestedScope.vocals && hasVocals && mediaDurabilityRef.current.vocals !== false) {
        vocalProjectSaved = await handleCreateProjectRef.current?.({ automatic: true, agentSelection: currentSelectedAgents });
        updatePipelineStep('vocals', vocalProjectSaved ? 'done' : 'error',
          vocalProjectSaved ? '' : 'The vocal is ready, but the production could not be saved to your project. Resume to retry the save.');
      }
      const failedSteps = unfinishedProductionSteps(pipelineStepsRef.current);
      if (failedSteps.length > 0) {
        const pausedJob = await checkpointCurrentProduction({
          status: 'needs_attention',
          currentStep: failedSteps[0].id,
          steps: pipelineStepsRef.current,
          lastError: failedSteps.filter(step => step.status === 'error')
            .map(step => `${step.label}: ${step.errorMessage || 'did not finish'}`).join('; ')
        });
        if (pausedJob) setRecoveredProductionJob(pausedJob);
        toast(
          pausedJob ? 'Production paused. Review the failed stages and resume when ready.'
            : 'Production paused. Cloud save is unconfirmed. Keep this session open.',
          { id: 'orch-partial-complete', icon: '⚠️', duration: 8000 }
        );
      } else {
        await checkpointCurrentProduction({
          status: 'completed',
          currentStep: pipelineStepsRef.current[pipelineStepsRef.current.length - 1]?.id,
          steps: pipelineStepsRef.current,
          lastError: ''
        });
        setRecoveredProductionJob(null);
        toast.success(vocalProjectSaved ? 'Production is ready and saved to your projects.' : completionMessage);
        Analytics.featureUsed(includeVocals ? 'full_song_pipeline' : 'song_draft_pipeline');
      }
      
    } catch (err) {
      console.error('Generation error:', err);
      await Promise.allSettled([pipelinePromises.beatAudio, pipelinePromises.image]);
      const pausedJob = await checkpointCurrentProduction({
        status: 'needs_attention',
        steps: pipelineStepsRef.current,
        lastError: err.message || 'The production pipeline stopped unexpectedly.'
      });
      if (pausedJob) setRecoveredProductionJob(pausedJob);
      if (textProviderBlocked) return;
      toast.error(
        <div>
          <strong>Generation failed</strong>
          <p style={{ fontSize: '12px', marginTop: '4px' }}>
            {err.message || 'Check your connection and try again'}
          </p>
        </div>,
        { id: 'orch-gen-fail', duration: 4000 }
      );
    } finally {
      toast.dismiss('gen-all');
      // Close SSE connection
      if (eventSource) { try { eventSource.close(); } catch {} }
      pipelineSessionIdRef.current = null;
      setIsGenerating(false);
      setGeneratingSlots({ lyrics: false, audio: false, visual: false, video: false });
      // Reset media generation guards so retries aren't blocked
      setGeneratingMedia({ audio: false, image: false, video: false, vocals: false });
      
      // Keep pipeline steps visible longer so user can see results/retry errors
      // Only auto-clear if ALL steps succeeded (no errors to retry)
      const hasErrors = pipelineStepsRef.current.some(s => s.status === 'error');
      if (!hasErrors) {
        setTimeout(() => setPipelineSteps([]), 8000);
      }
      // If there are errors, keep pipeline visible until user dismisses or retries
    }
  };

  const startQuickCreate = (outcome = quickOutcome) => {
    if (!songIdea.trim()) {
      toast.error('Please enter a song idea', { id: 'orch-no-idea' });
      return;
    }

    const plan = quickProductionPlan(outcome);
    const { agentSelection } = plan;

    // Resolve one coherent run configuration before generation. React state
    // setters are asynchronous; calling handleGenerate immediately after the
    // preset used to send the previous BPM (often 120) on the first request,
    // while the UI later displayed the genre preset (for example 130).
    const detectedGenre = detectGenreFromPrompt(songIdea);
    const runGenre = detectedGenre || quickGenre;
    const explicitBpmMatch = songIdea.match(/\b(\d{2,3})\s*bpm\b/i);
    const explicitBpm = explicitBpmMatch ? Number(explicitBpmMatch[1]) : null;
    const validExplicitBpm = explicitBpm && explicitBpm >= 40 && explicitBpm <= 240
      ? explicitBpm
      : null;

    setSelectedAgents(agentSelection);
    setQuickGenre(runGenre);
    applyGenrePreset(runGenre);
    if (validExplicitBpm) setProjectBpm(validExplicitBpm);
    const briefPreferences = quickBriefPreferences(songIdea, ALL_LANGUAGES);
    if (briefPreferences.language) setLanguage(briefPreferences.language);
    if (plan.includeVocals && briefPreferences.duration) {
      setDuration(briefPreferences.duration);
      setUseBars(false);
    }

    const generationOptions = {
      agentSelection,
      includeVocals: plan.includeVocals,
      completionMessage: plan.completionMessage
    };
    // Run through the latest callback after React commits the preset/BPM state.
    setTimeout(() => handleGenerateRef.current?.(generationOptions), 0);
  };

  // Regenerate single slot
  const handleRegenerate = async (slot) => {
    // PREVENT DUPLICATE CALLS — but never silently: a click that does nothing
    // reads as a broken button.
    if (isGenerating || generatingSlots[slot]) {
      toast('Still generating — Redo will be available when this finishes.', { id: `redo-busy-${slot}` });
      return;
    }

    if (!selectedAgents[slot]) {
      toast.error('Pick an agent for this slot first, then Redo.', { id: `redo-agent-${slot}` });
      return;
    }

    const agent = AGENTS.find(a => a.id === selectedAgents[slot]);
    if (!agent) return;

    setGeneratingSlots(prev => ({ ...prev, [slot]: true }));

    
    const rewritesSongLyrics = slot === 'lyrics' && outputFormat === 'music' && creatorMode !== 'creator';
    const previousLyrics = rewritesSongLyrics ? outputsRef.current.lyrics || outputs.lyrics : null;
    if (!rewritesSongLyrics) setOutputs(prev => ({ ...prev, [slot]: null }));
    const performancePlan = rewritesSongLyrics
      ? songPerformancePlan(crypto.randomUUID(), { previousId: lastSongPlanRef.current }) : null;
    try {
      const headers = await getHeaders();
      const slotConfig = GENERATOR_SLOTS.find(s => s.key === slot);
      
      const modelId = model === 'Gemini 2.5 Pro' ? 'gemini-2.5-pro' :
                     model === 'Gemini 2.5 Flash Lite' ? 'gemini-2.5-flash-lite' : 'gemini-2.5-flash';

      const response = await fetch(`${BACKEND_URL}/api/generate`, {
        method: 'POST',
        headers,
        body: JSON.stringify(slot === 'visual' ? artworkDirectionRequest(songIdea, {
          language, model: modelId, referenceUrl: visualDnaUrl, context: outputsRef.current.lyrics
        }) : {
          prompt: `Create fresh ${slotConfig.title.toLowerCase()} content for: "${songIdea}"`,
          systemInstruction: rewritesSongLyrics ? lyricWritingInstruction({
            genre: style, language, bpm: projectBpm, performance: performancePlan.lyrics,
            arrangement: voiceSource === 'personal' && !shortVoiceSong
              ? 'Write one verse and hook using at most 400 characters, including section labels.'
              : songLyricStructure(duration, songStructure),
            previousLyrics,
          }) : creatorMode === 'creator'
            ? `You are ${agent.name}. Create NEW and DIFFERENT content for a ${style} project about: "${songIdea}". Be creative and fresh. This is for content creators — optimize for social media, YouTube, podcasts, and marketing.
          ${(slot !== 'lyrics' && outputs.lyrics) ? `HERE IS THE CURRENT SCRIPT - USE IT FOR CONTEXT: "${outputs.lyrics.substring(0, 500)}"` : ''}
          ${slot === 'lyrics' ? 'Write ONLY the script with clear section labels like [Hook], [Intro], [Section], [CTA], [Outro]. No intro fluff.' : ''}
          ${slot === 'audio' ? `Briefly describe background music or sound design (${useBars ? bars + ' bars' : duration + ' seconds'}) with BPM: ${projectBpm}. Focus on mood, energy, and platform fit. Keep it under 80 words.` : ''}`
            : `You are ${agent.name}. Create NEW and DIFFERENT content for a ${style} song about: "${songIdea}". Be creative and fresh.
          ${(slot !== 'lyrics' && outputs.lyrics) ? `HERE ARE THE CURRENT LYRICS - USE THEM FOR CONTEXT: "${outputs.lyrics.substring(0, 500)}"` : ''}
          ${slot === 'lyrics' ? `Write ONLY the lyrics in ${language} (verses, hooks, chorus) with clear labels like [Verse] or [Chorus]. START with [Verse 1] — no title, no intro text, no descriptions.${language !== 'English' ? ` ALL lyrics MUST be in ${language}.` : ''}` : ''}
          ${slot === 'audio' ? `Briefly describe a high-quality beat concept (${useBars ? bars + ' bars' : duration + ' seconds'}) with BPM: ${projectBpm}. Focus on mood, instrumentation, and energy. Keep it under 80 words for the Beat Agent.` : ''}`,
          model: modelId,
          duration: duration,
          language: language
        }),
        signal: createTimeoutSignal(90000)
      });
      
      let data;
      if (response.headers.get('content-type')?.includes('application/json')) {
        data = await response.json();
      } else {
        throw new Error(`Invalid server response (${response.status})`);
      }

      if (response.ok) {
        if (rewritesSongLyrics) {
          const lyrics = readGeneratedLyrics(data.output);
          if (!lyrics) throw new Error(LYRIC_FORMAT_ERROR);
          if (songsRepeatLyrics(lyrics, previousLyrics)) {
            toast.error('The writer repeated the previous lyrics. Your existing lyrics and audio are still available.', { id: 'orch-regen' });
            return;
          }
          data.output = lyrics;
        }
        setOutputs(prev => ({ ...prev, [slot]: data.output }));
        outputsRef.current[slot] = data.output;
        toast.success(`${slotConfig.title} regenerated!`);

        // For media slots: also regenerate the actual media file, not just the text description
        if (slot === 'lyrics' && data.output) {
          // Re-generate vocals with updated lyrics (if beat audio available)
          try {
            toast.loading('Re-generating vocals with new lyrics...', { id: 'regen-lyrics' });
            const regenerated = await handleGenerateVocals(data.output, { performancePlan });
            if (!regenerated) throw new Error('The new vocal take did not finish.');
            toast.success('Vocals regenerated with new lyrics!', { id: 'regen-lyrics' });
          } catch (vocalErr) {
            console.error('[Regenerate] Vocal regen after lyrics update failed:', vocalErr);
            toast.error('Lyrics updated but vocal generation failed. Try generating vocals manually.', { id: 'regen-lyrics' });
          }
        } else if (slot === 'video' && data.output) {
          toast.loading('Regenerating video...', { id: 'regen-video' });
          try {
            await handleGenerateVideo(data.output);
            // Auto-mux with audio if available
            const latestAudio = mediaUrlsRef.current.mixedAudio || mediaUrlsRef.current.audio;
            const latestVideo = mediaUrlsRef.current.video;
            if (latestVideo && latestAudio) {
              toast.loading('Syncing audio to video...', { id: 'regen-video' });
              await autoMuxVideoWithAudio(latestVideo, latestAudio, headers);
            }
            toast.success('Video regenerated with audio!', { id: 'regen-video' });
          } catch (vidErr) {
            console.error('[Regenerate] Video media regen failed:', vidErr);
            toast.error('Video description updated but media generation failed', { id: 'regen-video' });
          }
        } else if (slot === 'audio' && data.output) {
          try {
            await handleGenerateAudio(data.output);
            toast.success('Beat regenerated!', { id: 'regen-audio' });
          } catch (audioErr) {
            console.error('[Regenerate] Audio media regen failed:', audioErr);
          }
        } else if (slot === 'visual' && data.output) {
          try {
            await handleGenerateImage(data.output);
            toast.success('Image regenerated!', { id: 'regen-image' });
          } catch (imgErr) {
            console.error('[Regenerate] Image media regen failed:', imgErr);
          }
        }
      } else {
        toast.error(data.error || `Failed to regenerate ${slotConfig.title}`, { id: 'orch-regen' });
      }
    } catch (regenErr) {
      console.error('[Orchestrator] Regeneration error:', regenErr);
      toast.error(rewritesSongLyrics && regenErr.message === LYRIC_FORMAT_ERROR ? LYRIC_FORMAT_ERROR : 'Regeneration failed', { id: 'orch-regen' });
    } finally {
      setGeneratingSlots(prev => ({ ...prev, [slot]: false }));
    }
  };

  // Keep ref in sync so clearAndGenerate/saveAndGenerate always call latest version
  handleGenerateRef.current = handleGenerate;

  // Media generation functions
  const handleGenerateAudio = async (directInput = null) => {
    // PREVENT DUPLICATE CALLS
    if (generatingMedia.audio) {
      devWarn('[handleGenerateAudio] Already generating audio, skipping');
      return false;
    }

    // Use directInput (only if string), outputsRef, or current outputs (fallback)
    const audioPrompt = (typeof directInput === 'string' ? directInput : null) || outputsRef.current.audio || outputs.audio;

    devLog('[handleGenerateAudio] Starting generation:', { 
      hasDirectInput: !!directInput, 
      promptLength: audioPrompt?.length || 0,
      engine: 'auto'
    });

    if (!audioPrompt) {
      console.error('[handleGenerateAudio] No audio prompt found');
      toast.error('Generate Beat DNA first', { id: 'orch-need-beat' });
      return false;
    }
    
    lastAudioErrorRef.current = '';
    setGeneratingMedia(prev => ({ ...prev, audio: true }));
    const waitTime = duration > 120 ? '3 minutes' : (duration > 60 ? '2 minutes' : '60 seconds');
    toast.loading(`Synthesizing AI beat (${waitTime})...`, { id: 'gen-audio' });
    
    try {
      const headers = await getPaidStepHeaders('beat-audio');

      // Clean prompt of AI fluff
      const { content: cleanAudioPrompt } = splitCreativeContent(audioPrompt);
      const cleanAudioPromptText = cleanAudioPrompt || audioPrompt;
      
      devLog('[handleGenerateAudio] Making API call to:', `${BACKEND_URL}${BEAT_GENERATION_ENDPOINT}`);
      devLog('[handleGenerateAudio] Duration:', duration, 'Engine:', 'Beat Agent auto-selection');

      const response = await fetch(`${BACKEND_URL}${BEAT_GENERATION_ENDPOINT}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(beatGenerationRequest({
          prompt: typeof cleanAudioPromptText === 'string'
            ? (cleanAudioPromptText.substring(0, 1000) + (arrangementSections ? '\n' + arrangementToPrompt(arrangementSections, projectBpm) : ''))
            : 'Professional music production',
          genre: (style || 'hip-hop').toLowerCase().split('/')[0].trim(),
          mood: mood.toLowerCase() || 'energetic',
          bpm: parseInt(projectBpm) || 90,
          durationSeconds: parseInt(duration) || (structure === 'Radio Edit' || structure === 'Extended' ? 150 : 120),
          songStructure: songStructure || 'full', // single, full, extended — helps backend sync arrangement
          arrangement: arrangementSections ? arrangementSections.map(s => ({ type: s.type, label: s.label, bars: s.bars })) : null,
          referenceAudio: audioDnaUrl || null,
          outputFormat: outputFormat, // music, social, podcast, tv
          highMusicality: highMusicality, // Send Udio-style musicality flag
          seed: seed,
          stem: stemType,
        })),
        // The backend may spend up to 60s on Stability before falling through
        // to Replicate. Keep the first request alive across that failover so a
        // successful fallback is not reported as a failed first attempt.
        signal: createTimeoutSignal(300000)
      });
      
      devLog('[handleGenerateAudio] Response status:', response.status);
      
      let data;
      const contentType = response.headers.get('content-type');
      if (contentType && contentType.includes('application/json')) {
        data = await response.json();
      } else {
        const text = await response.text();
        console.error('[handleGenerateAudio] Non-JSON response:', text);
        throw new Error(`Invalid audio response (${response.status})`);
      }

      if (response.ok) {
        devLog('[Orchestrator] Audio generation response success:', { 
          hasUrl: !!(data.audioUrl || data.output), 
          isReal: data.isRealGeneration,
          source: data.source 
        });
        
        const finalUrl = data.audioUrl || data.output;
        if (finalUrl) {
          lastAudioErrorRef.current = '';
          mediaDurabilityRef.current.audio = data.isDurable !== false;
          const replacement = replacedSongSource('audio', { audioUrl: finalUrl });
          setActivePerformance(null);
          setRenderedMixSignature('');
          setFinalMixPreview(null);
          currentSongSessionRef.current = { ...currentSongSessionRef.current, performance: null, renderedMixSignature: '' };
          setMediaUrls(prev => ({ ...prev, ...replacement.media }));
          mediaUrlsRef.current = { ...mediaUrlsRef.current, ...replacement.media };
          setGenerationProviders(prev => ({ ...prev, audio: data.source || data.provider || 'ai' }));
          
          // Ensure outputs.audio is set so the asset is included in the project save
          setOutputs(prev => ({ 
            ...prev, 
            audio: prev.audio || `Professional ${style} beat generated at ${projectBpm} BPM`
          }));

          // DURATION TRUNCATION WARNING
          if (data.wasTruncated) {
            toast(`Beat duration was ${data.actualDuration}s (max for ${data.provider}). Requested: ${duration}s. Consider Stability AI for longer beats.`, {
              icon: '⚠️',
              duration: 6000,
              style: { borderLeft: "4px solid var(--studio-border, #d8d5c9)" }
            });
          }
          // Store actual beat duration for downstream alignment (vocal gen, mux)
          actualBeatDurationRef.current = data.actualDuration ?? duration;

          // AUTO-SYNC TO EXISTING PROJECT: Add the audio asset to the project library immediately
          if (existingProject && (onSaveToProject || onCreateProject)) {
            const saveFunc = onSaveToProject || onCreateProject;
            
            // Count existing versions
            const audioVersions = (existingProject.assets || []).filter(a => a.type === 'audio').length;
            const versionLabel = audioVersions > 0 ? ` (Take ${audioVersions + 1})` : '';

            devLog(`[handleGenerateAudio] Auto-syncing audio to project: ${existingProject.id} as version ${audioVersions + 1}`);
            
            const audioAsset = {
              id: `audio-${crypto.randomUUID()}`,
              title: `Beat Lab Production${versionLabel}`,
              type: 'audio',
              agent: 'Beat Lab',
              content: cleanAudioPromptText.substring(0, 500),
              audioUrl: finalUrl,
              storagePath: data.storagePath || data.audioStoragePath || null,
              provider: data.source || data.provider || null,
              mimeType: data.mimeType || 'audio/mpeg',
              version: audioVersions + 1,
              settings: {
                genre: style,
                mood: mood,
                bpm: projectBpm,
                engine: 'auto',
                referencedAudioId: audioDnaUrl ? 'dna-ref' : null
              },
              createdAt: new Date().toISOString()
            };

            try {
              await confirmProjectSave(saveFunc, {
                ...existingProject,
                assets: [audioAsset, ...(existingProject.assets || [])],
                mediaUrls: { ...existingProject.mediaUrls, ...mediaUrlsRef.current },
                updatedAt: new Date().toISOString()
              });
              setIsSaved(true);
            } catch (saveErr) {
              devWarn('[handleGenerateAudio] Background save failed:', saveErr);
              setIsSaved(false);
              lastAudioErrorRef.current = saveErr.message || 'Beat created but cloud save failed. Save the current take before retrying.';
              toast.error(lastAudioErrorRef.current, { id: 'orch-audio-save' });
              return false;
            }
          }

          if (data.isDurable === false) {
            lastAudioErrorRef.current = 'The beat was created but cloud storage failed. Download it now; it is not yet safe to close this page.';
            toast.error(lastAudioErrorRef.current, { id: 'gen-audio', duration: 9000 });
            return false;
          }
          toast.success(`Release-candidate beat generated via ${data.provider || 'premium audio'}`, { id: 'gen-audio' });
          return true;
        } else {
          console.error('[handleGenerateAudio] No URL in successful response:', data);
          lastAudioErrorRef.current = 'The premium provider returned no playable audio. No credits were charged.';
          toast.error('No audio returned from server', { id: 'gen-audio' });
          return false;
        }
      } else {
        // Use already-parsed data
        const errData = data || {};
        console.error('[Orchestrator] Audio generation failed:', errData);
        
        // DISTINGUISH BETWEEN USER AND SYSTEM CREDIT ISSUES
        if (errData.isSystemCreditIssue || response.status === 503) {
          lastAudioErrorRef.current = 'Premium beat generation is temporarily unavailable because the provider account needs credits. Your Studio balance was not charged.';
          toast.error(
            <div style={{ padding: '4px' }}>
              <div style={{ fontWeight: 'bold', display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Zap size={14} color="var(--studio-warning, #806023)" fill="var(--studio-warning, #806023)" />
                System Maintenance
              </div>
              <p style={{ fontSize: '12px', marginTop: '4px', opacity: 0.9 }}>
                The AI engine is currently being refilled with credits. Your personal balance was not affected.
              </p>
            </div>, 
            { id: 'gen-audio', duration: 8000, style: { borderLeft: "4px solid var(--studio-border, #d8d5c9)" } }
          );
        } else if (errData.isUserCreditIssue || response.status === 403) {
          lastAudioErrorRef.current = 'Your Studio generation balance is insufficient for this beat.';
          toast.error(
            <div style={{ padding: '4px' }}>
              <div style={{ fontWeight: 'bold' }}>Insufficient Credits</div>
              <p style={{ fontSize: '12px', marginTop: '4px' }}>
                You have run out of generation credits. Please buy more to continue creating.
              </p>
            </div>, 
            { id: 'gen-audio', duration: 6000 }
          );
        } else {
          lastAudioErrorRef.current = errData.details || errData.error || `Audio generation failed (${response.status}).`;
          toast.error(errData.details || errData.error || `Audio generation failed (${response.status})`, { id: 'gen-audio' });
        }
        return false;
      }
    } catch (err) {
      console.error('[Orchestrator] Audio generation catch block:', err);
      lastAudioErrorRef.current = err?.name === 'AbortError'
        ? 'Premium beat generation timed out. No credits were charged; retry when the provider is ready.'
        : (err.message || 'Premium beat generation failed.');
      toast.error(`Generation failed: ${err.message}`, { id: 'gen-audio' });
      return false;
    } finally {
      setGeneratingMedia(prev => ({ ...prev, audio: false }));
    }
  };


  const vocalCreationInFlightRef = useRef(false);
  async function saveAlternateVocal(take) {
    const projectId = activeVocalProjectRef.current;
    const saved = await handleCreateProjectRef.current?.({ automatic: true, alternateTake: take });
    if (mountedRef.current && auth.currentUser?.uid === storageOwner && activeVocalProjectRef.current === projectId) {
      setUnsavedAlternateVocal(saved ? null : take);
      if (saved) setLatestRevisionPreview({ projectId, url: take.mixedAudioUrl });
    }
    return saved === true;
  }

  async function reviseSongTake(direction = '') {
    const kind = vocalEntry?.revisionKind || 'voice';
    if (kind !== 'lyrics') return handleGenerateVocals(null, { alternate: true, revisionDirection: direction });
    if (vocalCreationInFlightRef.current || isGenerating || savingProjectRef.current) return false;
    const previousLyrics = outputsRef.current.lyrics || outputs.lyrics;
    const projectAtStart = activeVocalProjectRef.current;
    const plan = songPerformancePlan(crypto.randomUUID(), { previousId: lastSongPlanRef.current });
    vocalCreationInFlightRef.current = true;
    setGeneratingMedia(prev => ({ ...prev, vocals: true }));
    let lyrics;
    try {
      const headers = await getHeaders();
      if (!headers.Authorization) throw new Error('Sign in again before rewriting lyrics.');
      const response = await fetch(BACKEND_URL + '/api/generate', {
        method: 'POST', headers: { ...headers, 'Content-Type': 'application/json', 'Idempotency-Key': 'rewrite-' + crypto.randomUUID() },
        body: JSON.stringify({
          prompt: songIdea, model: 'gemini-2.5-flash', language,
          systemInstruction: lyricWritingInstruction({
            genre: style, language, bpm: projectBpm, previousLyrics,
            performance: [direction, plan.lyrics].filter(Boolean).join('. '),
            arrangement: songLyricStructure(duration, songStructure),
          }),
        }),
        signal: createTimeoutSignal(90000),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || data.error || 'Lyrics could not be rewritten.');
      if (!mountedRef.current || activeVocalProjectRef.current !== projectAtStart || auth.currentUser?.uid !== storageOwner) return false;
      lyrics = readGeneratedLyrics(data.output);
      if (!lyrics || songsRepeatLyrics(lyrics, previousLyrics)) throw new Error('The rewrite did not return distinct lyrics. Your current song is still active.');
    } catch (error) {
      toast.error(error.message || 'The lyrics could not be rewritten.');
      return false;
    } finally {
      vocalCreationInFlightRef.current = false;
      setGeneratingMedia(prev => ({ ...prev, vocals: false }));
    }
    return handleGenerateVocals(lyrics, { alternate: true, performancePlan: plan, revisionDirection: direction });
  }

  const handleGenerateVocals = async (directInput = null, { useCheckpointKey = false, alternate = false, performancePlan = null, revisionDirection = '' } = {}) => {
    if (vocalCreationInFlightRef.current) return false;
    if (alternate && (isGenerating || savingProjectRef.current || unsavedAlternateVocal)) return false;
    const requestedProjectId = activeVocalProjectRef.current;
    lastAudioErrorRef.current = '';
    expandSection('lyrics');
    expandSection('vocalEngine');
    if (!auth?.currentUser) { toast.error('Please sign in to generate vocals'); return false; }
    const manualLyrics = outputFormat === 'music' ? personalLyricsExcerpt.trim() : '';
    const lyricsText = (typeof directInput === 'string' ? directInput : null) || manualLyrics || outputsRef.current.lyrics || outputs.lyrics;
    const vocalLyricsExcerpt = manualLyrics && lyricsText === manualLyrics ? manualLyrics : generatedVocalExcerpt(lyricsText);
    const selection = resolvePersonalVoiceSelection({ voiceSource, voiceStyle, readiness: personalVoiceStatus });
    if (selection.blocked) {
      setShowAssets(true);
      toast.error(personalVoiceStatus.detail, { id: 'orch-voice-required' });
      return false;
    }
    if (alternate && selection.voiceSource === 'personal' && !shortVoiceSong) {
      toast.error('Choose a saved short voice sample or a studio performer to create a full alternate song.');
      return false;
    }
    try {
      const takePlan = outputFormat === 'music' ? performancePlan || songPerformancePlan(crypto.randomUUID(), {
        previousId: lastSongPlanRef.current,
      }) : null;
      if (takePlan) lastSongPlanRef.current = takePlan.id;
      const request = vocalGenerationRequest({
        prompt: lyricsText, style: selection.voiceStyle, voiceSource: selection.voiceSource,
        rapStyle, genre: genre || style.toLowerCase().split('/')[0].trim(), language,
        duration: (shortVoiceSong ? duration : actualBeatDurationRef.current || duration) || 120, bpm: projectBpm,
        quality: vocalQuality, outputFormat,
        musicalDirection: songIdea || outputsRef.current.audio || outputs.audio,
        performanceDirection: [revisionDirection, takePlan?.music].filter(Boolean).join('. '),
        mood, songStructure, personalLyricsExcerpt: vocalLyricsExcerpt, personalReferenceId, shortVoiceSong,
        speakerUrl: voiceSampleUrl, elevenLabsVoiceId: clonedVoiceId || elevenLabsVoiceId,
        referenceSongUrl: selection.voiceSource === 'studio' ? referenceSongUrl || null : null,
        songReferences: songReferences.map(ref => ({ ...(ref.assetId ? { assetId: ref.assetId } : {}), url: ref.url })),
        backingTrackUrl: alternate || shortVoiceSong ? null : mediaUrlsRef.current.audio || null,
      });
      vocalCreationInFlightRef.current = true;
      setGeneratingMedia(prev => ({ ...prev, vocals: true }));
      toast.loading('Creating your musical performance and matching stems…', { id: 'gen-vocals' });
      const headers = await getPaidStepHeaders('vocals');
      // An explicit new take/retry is a new purchase attempt; resumable pipeline
      // submissions retain their checkpoint key for duplicate-submit protection.
      if (!useCheckpointKey) headers['Idempotency-Key'] = `vocal-take-${crypto.randomUUID()}`;
      const data = useCheckpointKey && productionJobIdRef.current
        ? await requestPackageVocal(BACKEND_URL, { jobId: productionJobIdRef.current, request, headers })
        : await requestVocalGeneration(BACKEND_URL, { request, headers });
      if (!mountedRef.current || auth.currentUser?.uid !== storageOwner || activeVocalProjectRef.current !== requestedProjectId) return false;
      if (alternate) {
        if (data.isDurable === false || !data.instrumentalUrl || !data.mixedAudioUrl) {
          throw new Error('The alternate did not return saved vocals, accompaniment, and a master. Your current song is still active.');
        }
        const take = vocalTakeAsset(data, {
          id: `vocal-${data.performanceId || crypto.randomUUID()}`, title: 'Alternate vocal take', content: request.prompt,
          settings: { ...request, voiceSource: selection.voiceSource, voiceStyle: selection.voiceStyle, shortVoiceSong, performancePlanId: takePlan?.id,
            replacesLyrics: vocalEntry?.revisionKind === 'lyrics',
            voiceSampleUrl, voiceSampleName: singingLibrary.references.find(reference => reference.id === personalReferenceId)?.name || null },
        });
        toast.dismiss('gen-vocals');
        return await saveAlternateVocal(take);
      }
      const replacement = replacedSongSource('vocals', data, crypto.randomUUID());
      if (mediaUrlsRef.current.video && soundtrackChanged(mediaUrlsRef.current, replacement.media)) {
        replacement.media.video = null;
        setMusicVideoUrl(null);
        productionVideoJobRef.current = null;
        if (useCheckpointKey) {
          updatePipelineStep('video', 'pending');
          updatePipelineStep('mux', 'pending');
        }
      }
      setActivePerformance(replacement.performance);
      setFinalMixPreview(null);
      currentSongSessionRef.current = { ...currentSongSessionRef.current,
        performance: replacement.performance, renderedMixSignature: replacement.renderedMixSignature };
      setRenderedMixSignature(replacement.renderedMixSignature);
      mediaDurabilityRef.current.vocals = data.isDurable !== false;
      mediaUrlsRef.current = { ...mediaUrlsRef.current, ...replacement.media };
      setMediaUrls(prev => ({ ...prev, ...replacement.media }));
      setGenerationProviders(prev => ({ ...prev, vocals: data.provider || 'ai',
        ...(data.instrumentalUrl ? { audio: data.provider || 'ai' } : {}) }));
      outputsRef.current = { ...outputsRef.current, vocals: request.prompt };
      setOutputs(prev => ({ ...prev, vocals: request.prompt }));
      const vocalAsset = vocalTakeAsset(data, { id: `vocal-${replacement.performance?.id || crypto.randomUUID()}`,
        content: request.prompt, settings: { ...request, voiceSource: selection.voiceSource,
          voiceStyle: selection.voiceStyle,
          personalLyricsExcerpt: selection.voiceSource === 'personal' && !shortVoiceSong ? request.prompt : personalLyricsExcerpt,
          shortVoiceSong, performancePlanId: takePlan?.id } });
      generatedVocalAssetRef.current = vocalAsset;
      let saved = data.isDurable !== false;
      if (!saved) lastAudioErrorRef.current = 'The vocal was created but could not be saved to cloud storage. Download it before closing.';
      if (saved && !useCheckpointKey && existingProject && (onSaveToProject || onCreateProject)) {
        try {
          const updated = projectWithVocalTake(existingProject, vocalAsset);
          await confirmProjectSave(onSaveToProject || onCreateProject, updated);
          setIsSaved(true);
        } catch (saveError) {
          saved = false; setIsSaved(false);
          lastAudioErrorRef.current = 'The vocal was created but could not be added to the project. Retry saving the take.';
          toast.error(saveError.message || 'Vocal created but cloud save failed.', { id: 'orch-vocal-save' });
        }
      }
      if (saved && !existingProject && !useCheckpointKey) {
        saved = await handleCreateProjectRef.current?.({ automatic: true }) === true;
        if (!saved) lastAudioErrorRef.current = 'The vocal was created but could not be added to the project. Retry saving the take.';
      }
      if (!saved) toast.error('Vocal created, but cloud save did not finish. Download it and retry saving.', { id: 'gen-vocals' });
      else if (useCheckpointKey) toast.dismiss('gen-vocals');
      else toast.success('Vocal take saved to this project.', { id: 'gen-vocals' });
      return saved;
    } catch (error) {
      console.error('[Orchestrator] Vocal generation error:', error);
      lastAudioErrorRef.current = error.message || 'Vocal generation failed';
      toast.error(lastAudioErrorRef.current, { id: 'gen-vocals' });
      return false;
    } finally {
      vocalCreationInFlightRef.current = false;
      setGeneratingMedia(prev => ({ ...prev, vocals: false }));
    }
  };

  const handleUploadVoiceSample = async (e) => {
    const file = e.target.files[0];
    if (!file) return;

    // AUTH GUARD: Require sign-in before uploading voice sample
    if (!auth?.currentUser) {
      toast.error('Please sign in to upload a voice sample');
      e.target.value = '';
      return;
    }

    // Check size limit (10MB)
    if (file.size > 10 * 1024 * 1024) {
      toast.error('File too large (max 10MB)');
      return;
    }

    // Duration guard: the singing-clone engine (MiniMax Music) requires a
    // sample of at least 15 seconds to reproduce the voice as a full sung
    // song. Shorter clips fall back to lower-quality speech, so block them.
    //
    // NOTE: mobile browsers (iOS Safari in particular, and many in-app
    // webviews) frequently report `duration: 0` or `Infinity` on the very
    // first `loadedmetadata` event for phone-recorded .mp3/.wav files —
    // this is NOT the real duration, just metadata that hasn't finished
    // loading yet. Treating that placeholder as "too short" was rejecting
    // valid phone recordings. Only trust a duration reading that is finite
    // AND greater than 0; anything else is treated as "unknown" and the
    // upload is allowed through (the backend validates length as needed).
    try {
      const durationSec = await new Promise((resolve) => {
        const objUrl = URL.createObjectURL(file);
        const probe = new Audio();
        probe.preload = 'metadata';
        let settled = false;
        const finish = (d) => {
          if (settled) return;
          settled = true;
          URL.revokeObjectURL(objUrl);
          resolve(Number.isFinite(d) && d > 0 ? d : null);
        };
        probe.onloadedmetadata = () => {
          // Some mobile browsers report duration correctly only after
          // `durationchange` fires (loadedmetadata can be a placeholder).
          if (Number.isFinite(probe.duration) && probe.duration > 0) {
            finish(probe.duration);
          }
        };
        probe.ondurationchange = () => finish(probe.duration);
        probe.onerror = () => finish(null);
        // Safety net: don't block the upload indefinitely if metadata
        // never resolves on a given device.
        setTimeout(() => finish(null), 3000);
        probe.src = objUrl;
      });
      if (durationSec !== null && durationSec < 15) {
        toast.error(`Voice sample is ${Math.round(durationSec)}s — please use at least 15 seconds of clear singing or speaking for a higher-quality voice match.`);
        e.target.value = '';
        return;
      }
    } catch {
      // If duration can't be read, allow upload and let the backend decide.
    }

    setIsUploadingSample(true);
    toast.loading('Uploading voice sample...', { id: 'voice-upload' });

    try {
      const headers = await getHeaders();
      
      // Convert file to base64 for /api/upload-asset
      const reader = new FileReader();
      reader.readAsDataURL(file);
      reader.onload = async () => {
        try {
          const base64Data = reader.result;
          
          const response = await fetch(`${BACKEND_URL}/api/upload-asset`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              data: base64Data,
              fileName: `voice-sample-${Date.now()}-${file.name.replace(/\s+/g, '-')}`,
              mimeType: file.type || 'audio/wav',
              assetType: 'audio'
            })
          });

          const result = await response.json();
          if (response.ok && result.url) {
            setVoiceSampleUrl(result.url);
            setVoiceSource('studio');
            toast.success('Voice sample saved. Choose Create My Voice to activate it before generation.', { id: 'voice-upload' });
            
            // Persist to the voice library through the API (single source of truth)
            if (auth.currentUser) {
              try {
                const saveResponse = await fetch(`${BACKEND_URL}/api/v2/voices/samples`, {
                  method: 'POST',
                  headers,
                  body: JSON.stringify({ url: result.url, name: file.name.replace(/\.[^/.]+$/, '') })
                });
                const saved = await saveResponse.json().catch(() => ({}));
                if (!saveResponse.ok) throw new Error(saved.error || `Save failed (${saveResponse.status})`);
                setSavedVoices(prev => [saved, ...prev]);
                toast.success('Voice saved to library');
              } catch (saveErr) {
                console.error('Failed to save voice to profile:', saveErr);
                toast.error('Sample uploaded but could not be added to your voice library', { id: 'voice-library-save' });
              }
            }
          } else {
            throw new Error(result.error || 'Upload failed');
          }
        } catch (err) {
          console.error('[Orchestrator] Voice upload error:', err);
          toast.error('Failed to upload sample', { id: 'voice-upload' });
        } finally {
          setIsUploadingSample(false);
        }
      };
      reader.onerror = () => {
        toast.error('Failed to read file');
        setIsUploadingSample(false);
      };
    } catch (err) {
      console.error('[Orchestrator] Voice upload error:', err);
      toast.error('Upload failed', { id: 'voice-upload' });
      setIsUploadingSample(false);
    }
  };

  // Multi-sample voice upload for ElevenLabs IVC cloning
  const handleUploadVoiceSamples = async (e) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;

    // AUTH GUARD: Require sign-in before uploading voice samples
    if (!auth?.currentUser) {
      toast.error('Please sign in to upload voice samples');
      e.target.value = '';
      return;
    }

    // Limit to 3 total samples
    const remaining = 3 - voiceSamples.length;
    if (remaining <= 0) {
      toast.error('Maximum 3 voice samples allowed');
      return;
    }
    const filesToUpload = files.slice(0, remaining);

    for (const file of filesToUpload) {
      if (file.size > 10 * 1024 * 1024) {
        toast.error(`${file.name} exceeds 10MB limit`);
        continue;
      }

      const loadingId = toast.loading(`Uploading ${file.name}...`);

      try {
        const base64 = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = reject;
          reader.readAsDataURL(file);
        });

        // Upload to Firebase Storage for permanent URL
        const headers = await getHeaders();
        const response = await fetch(`${BACKEND_URL}/api/upload-asset`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            data: base64,
            fileName: `voice-sample-${Date.now()}-${file.name.replace(/\s+/g, '-')}`,
            mimeType: file.type || 'audio/wav',
            assetType: 'audio'
          })
        });

        const result = await response.json();
        if (response.ok && result.url) {
          setVoiceSamples(prev => [...prev, {
            name: file.name,
            url: result.url,
            base64,
            assetId: result.assetId || null
          }]);
          toast.success(`${file.name} uploaded`, { id: loadingId });
        } else {
          throw new Error(result.error || 'Upload failed');
        }
      } catch (err) {
        console.error('[Orchestrator] Voice sample upload error:', err);
        toast.error(`Failed to upload ${file.name}`, { id: loadingId });
      }
    }

    // Reset the file input
    e.target.value = '';
  };

  // Clone voice using ElevenLabs Instant Voice Cloning
  // Sources: freshly queued uploads (base64 + assetId) and, when the queue has
  // room, the saved profile sample (voiceSampleUrl) so a user who already
  // uploaded their voice is never stuck at "0/3 samples".
  const savedSampleUsableForClone = !!voiceSampleUrl && !clonedVoiceId && !voiceSamples.some(s => s.url === voiceSampleUrl);
  const cloneSampleCount = voiceSamples.length + (savedSampleUsableForClone && voiceSamples.length < 3 ? 1 : 0);
  const canCloneVoice = cloneSampleCount >= 1 && voiceOwnershipConfirmed && !isCloningVoice;

  const handleCloneVoice = async () => {
    // AUTH GUARD: Require sign-in before cloning voice
    if (!auth?.currentUser) {
      toast.error('Please sign in to clone your voice');
      return;
    }

    if (cloneSampleCount < 1) {
      toast.error('Upload at least one 15s+ recording of your voice first');
      return;
    }
    if (!voiceOwnershipConfirmed) {
      toast.error('Confirm that you own this voice or have explicit permission before creating a personal voice.');
      return;
    }

    setIsCloningVoice(true);
    toast.loading('Cloning your voice...', { id: 'voice-clone' });

    try {
      const headers = await getHeaders();
      const uploadedSamples = voiceSamples.filter(s => s.base64 && s.assetId);
      const sampleUrls = savedSampleUsableForClone && uploadedSamples.length < 3 ? [voiceSampleUrl] : [];
      const response = await fetch(`${BACKEND_URL}/api/voice-clone`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          samples: uploadedSamples.map(s => s.base64),
          sourceAssetIds: uploadedSamples.map(s => s.assetId),
          sampleUrls,
          voiceName: 'My Voice',
          cloneConsent: {
            confirmed: voiceOwnershipConfirmed,
            mode: 'strict',
            version: '2026-08-07'
          }
        }),
        signal: createTimeoutSignal(90000)
      });

      const result = await response.json();
      if (response.ok && result.voiceId) {
        setClonedVoiceId(result.voiceId);
        setElevenLabsVoiceId(result.voiceId);
        setVoiceSource('personal');
        setVoiceStyle('cloned');
        setVoiceCatalogCheck({ status: 'checking', ownerUid: auth.currentUser?.uid });
        setVoiceCatalogRefresh(value => value + 1);
        toast.success('Voice created. Checking your saved voice before use.', { id: 'voice-clone' });

        // Add to saved voices
        const voiceEntry = {
          id: result.voiceId,
          voiceId: result.voiceId,
          name: result.name,
          provider: 'elevenlabs-ivc',
          type: 'cloned'
        };
        setSavedVoices(prev => [voiceEntry, ...prev]);
        setVoiceSamples([]);
      } else {
        throw new Error(result.error || result.details || 'Voice cloning failed');
      }
    } catch (err) {
      console.error('[Orchestrator] Voice cloning error:', err);
      toast.error(err.message || 'Voice cloning failed', { id: 'voice-clone' });
    } finally {
      setIsCloningVoice(false);
    }
  };

  // Upload artist image for video generation
  const handleUploadArtistImage = async (e) => {
    const file = e.target.files[0];
    if (!file) return;

    if (file.size > 10 * 1024 * 1024) {
      toast.error('File too large (max 10MB)');
      return;
    }

    const loadingId = toast.loading('Uploading artist image...');

    try {
      const base64 = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });

      const headers = await getHeaders();
      const response = await fetch(`${BACKEND_URL}/api/upload-asset`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          data: base64,
          fileName: `artist-image-${Date.now()}-${file.name.replace(/\s+/g, '-')}`,
          mimeType: file.type || 'image/png',
          assetType: 'image'
        })
      });

      const result = await response.json();
      if (response.ok && result.url) {
        setVisualDnaUrl(result.url);
        setVideoDnaUrl(result.url);
        toast.success('Artist image uploaded!', { id: loadingId });

        // Persist to Firestore
        if (storageOwner && auth.currentUser?.uid === storageOwner && db) {
          try {
            const userRef = doc(db, 'users', auth.currentUser.uid);
            await updateDoc(userRef, {
              visualDnaUrl: result.url,
              videoDnaUrl: result.url,
              lastDnaUpdate: Date.now()
            });
          } catch (saveErr) {
            devWarn('[Orchestrator] Failed to persist artist image:', saveErr);
          }
        }
      } else {
        throw new Error(result.error || 'Upload failed');
      }
    } catch (err) {
      console.error('[Orchestrator] Artist image upload error:', err);
      toast.error('Failed to upload image', { id: loadingId });
    }
  };

  // Upload reference audio for style matching
  const handleUploadReferenceAudio = async (e) => {
    const file = e.target.files[0];
    if (!file) return;

    if (file.size > 10 * 1024 * 1024) {
      toast.error('File too large (max 10MB)');
      return;
    }

    const loadingId = toast.loading('Uploading reference audio...');

    try {
      const base64 = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });

      const headers = await getHeaders();
      const response = await fetch(`${BACKEND_URL}/api/upload-asset`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          data: base64,
          fileName: `ref-audio-${Date.now()}-${file.name.replace(/\s+/g, '-')}`,
          mimeType: file.type || 'audio/mpeg',
          assetType: 'audio'
        })
      });

      const result = await response.json();
      if (response.ok && result.url) {
        setAudioDnaUrl(result.url);
        toast.success('Reference audio uploaded!', { id: loadingId });

        // Persist to Firestore
        if (storageOwner && auth.currentUser?.uid === storageOwner && db) {
          try {
            const userRef = doc(db, 'users', auth.currentUser.uid);
            await updateDoc(userRef, {
              audioDnaUrl: result.url,
              lastDnaUpdate: Date.now()
            });
          } catch (saveErr) {
            devWarn('[Orchestrator] Failed to persist reference audio:', saveErr);
          }
        }
      } else {
        throw new Error(result.error || 'Upload failed');
      }
    } catch (err) {
      console.error('[Orchestrator] Reference audio upload error:', err);
      toast.error('Failed to upload audio', { id: loadingId });
    }
  };

  // Upload reference song for vocal tone/style matching
  const handleUploadReferenceSong = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) {
      toast.error('File too large (max 10MB)');
      return;
    }
    setIsUploadingReferenceSong(true);
    const loadingId = toast.loading('Uploading reference song...');
    try {
      const base64 = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      const headers = await getHeaders();
      const response = await fetch(`${BACKEND_URL}/api/upload-asset`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          data: base64,
          fileName: `ref-song-${Date.now()}-${file.name.replace(/\s+/g, '-')}`,
          mimeType: file.type || 'audio/mpeg',
          assetType: 'audio'
        })
      });
      const result = await response.json();
      if (response.ok && result.url) {
        setReferenceSongUrl(result.url);
        toast.success('Reference song uploaded!', { id: loadingId });
      } else {
        throw new Error(result.error || 'Upload failed');
      }
    } catch (err) {
      console.error('[Orchestrator] Reference song upload error:', err);
      toast.error('Failed to upload reference', { id: loadingId });
    } finally {
      setIsUploadingReferenceSong(false);
    }
  };

  const handleUploadDna = async (slot, e) => {
    // PREVENT DUPLICATE CALLS
    if (isUploadingDna[slot]) return;

    const file = e.target.files[0];
    if (!file) return;

    // Check size limit (10MB)
    if (file.size > 10 * 1024 * 1024) {
      toast.error('File too large (max 10MB)');
      return;
    }

    setIsUploadingDna(prev => ({ ...prev, [slot]: true }));
    const loadingId = toast.loading(`Uploading ${slot} DNA...`, { id: `upload-dna-${slot}` });

    try {
      const headers = await getHeaders();
      const reader = new FileReader();
      reader.readAsDataURL(file);
      reader.onload = async () => {
        try {
          const base64Data = reader.result;
          const response = await fetch(`${BACKEND_URL}/api/upload-asset`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              data: base64Data,
              fileName: `${slot}-dna-${Date.now()}-${file.name.replace(/\s+/g, '-')}`,
              mimeType: file.type,
              assetType: (slot === 'visual' || slot === 'video') ? 'image' : 
                         (slot === 'audio') ? 'audio' : 'document'
            })
          });

          const result = await response.json();
          if (response.ok && result.url) {
            const url = result.url;
            if (slot === 'visual') setVisualDnaUrl(url);
            if (slot === 'audio') setAudioDnaUrl(url);
            if (slot === 'video') setVideoDnaUrl(url);
            if (slot === 'lyrics') setLyricsDnaUrl(url);

            // Industrial Strength Persistence: Save to User Profile
            if (storageOwner && auth.currentUser?.uid === storageOwner && db) {
              try {
                const userRef = doc(db, 'users', auth.currentUser.uid);
                await updateDoc(userRef, {
                  [`${slot}DnaUrl`]: url,
                  lastDnaUpdate: Date.now()
                });

                devLog(`[Orchestrator] Persisted ${slot} DNA to profile`);
              } catch (saveErr) {
                devWarn(`[Orchestrator] Failed to persist ${slot} DNA:`, saveErr);
              }
            }

            toast.success(`${slot === 'video' ? 'Image' : slot.charAt(0).toUpperCase() + slot.slice(1)} DNA attached!`, { id: loadingId });
          } else {
            throw new Error(result.error || 'Upload failed');
          }
        } catch (err) {
          console.error(`[Orchestrator] ${slot} DNA upload error:`, err);
          toast.error(`Failed to upload ${slot} DNA`, { id: loadingId });
        } finally {
          setIsUploadingDna(prev => ({ ...prev, [slot]: false }));
        }
      };
      reader.onerror = () => {
        toast.error('Failed to read file');
        setIsUploadingDna(prev => ({ ...prev, [slot]: false }));
      };
    } catch (err) {
      console.error(`[Orchestrator] ${slot} DNA upload error:`, err);
      toast.error('Upload failed', { id: loadingId });
      setIsUploadingDna(prev => ({ ...prev, [slot]: false }));
    }
  };

  // Save current generated image as Visual DNA reference
  const handleSetImageAsDna = useCallback(async () => {
    const url = mediaUrls.image;
    if (!url) return;
    setVisualDnaUrl(url);
    setVideoDnaUrl(url);
    toast.success('Image saved as Visual DNA reference!');
    if (storageOwner && auth.currentUser?.uid === storageOwner && db) {
      try {
        const userRef = doc(db, 'users', auth.currentUser.uid);
        await updateDoc(userRef, {
          visualDnaUrl: url,
          videoDnaUrl: url,
          lastDnaUpdate: Date.now()
        });
        devLog('[Orchestrator] Persisted generated image as Visual DNA');
      } catch (err) {
        devWarn('[Orchestrator] Failed to persist visual DNA:', err);
      }
    }
  }, [mediaUrls.image, storageOwner]);

  // Extract frame from video as fallback for image
  const extractFrameFromVideo = (videoUrl) => {
    return new Promise((resolve, reject) => {
      try {
        const video = document.createElement('video');
        video.crossOrigin = 'anonymous';
        video.muted = true;
        
        video.onloadeddata = () => {
          // Seek to 1 second or 10% of duration
          video.currentTime = Math.min(1, video.duration * 0.1);
        };
        
        video.onseeked = () => {
          clearTimeout(frameTimeout);
          try {
            const canvas = document.createElement('canvas');
            canvas.width = video.videoWidth || 640;
            canvas.height = video.videoHeight || 360;
            
            const ctx = canvas.getContext('2d');
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
            
            // Get as data URL
            const dataUrl = canvas.toDataURL('image/jpeg', 0.9);
            video.remove();
            resolve(dataUrl);
          } catch (e) {
            reject(e);
          }
        };
        
        video.onerror = () => {
          clearTimeout(frameTimeout);
          reject(new Error('Video load failed'));
        };
        
        // Set source and load
        video.src = videoUrl;
        video.load();
        
        // Timeout after 10 seconds — stored so it can be cancelled
        const frameTimeout = setTimeout(() => {
          video.remove();
          reject(new Error('Frame extraction timeout'));
        }, 10000);
        
      } catch (e) {
        reject(e);
      }
    });
  };

  const handleGenerateImage = async (directInput = null, runContext = null) => {
    // PREVENT DUPLICATE CALLS
    if (generatingMedia.image) return false;
    lastArtworkErrorRef.current = '';

    // Use directInput (only if string), outputsRef, or current outputs (fallback)
    const visualPromptText = (typeof directInput === 'string' ? directInput : null) || outputsRef.current.visual || outputs.visual;

    if (!visualPromptText) {
      toast.error('Generate Visual DNA first', { id: 'orch-need-visual' });
      return false;
    }
    setGeneratingMedia(prev => ({ ...prev, image: true }));
    toast.loading('Creating artwork. This can take a minute or more…', { id: 'gen-image' });
    
    try {
      const headers = await getHeaders();

      // Clean prompt of AI fluff — extract only creative content
      const { content: cleanVisualPrompt } = splitCreativeContent(visualPromptText);
      const visualPrompt = cleanVisualPrompt || visualPromptText;

      // Build contextual prompt: incorporate video scene description + lyrics theme for visual coherence
      const videoDesc = runContext ? runContext.video : outputsRef.current.video;
      const lyricsText = runContext ? runContext.lyrics : outputsRef.current.lyrics;
      let contextHint = '';
      if (videoDesc) {
        const { content: cleanVideoDesc } = splitCreativeContent(videoDesc);
        contextHint += ` Complementing the music video scene: ${(cleanVideoDesc || videoDesc).substring(0, 200)}.`;
      }
      if (lyricsText) {
        const { content: cleanLyrics } = splitCreativeContent(lyricsText);
        const themeSnippet = (cleanLyrics || lyricsText).substring(0, 120).replace(/\n/g, ' ');
        contextHint += ` Song theme: "${themeSnippet}"`;
      }
      devLog('[handleGenerateImage] Prompt length:', visualPrompt.length, 'hasDNA:', !!visualDnaUrl, 'hasVideoContext:', !!videoDesc);

      const response = await fetch(`${BACKEND_URL}/api/generate-image`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          prompt: artworkRequestPrompt(runContext?.brief ?? songIdea, visualPrompt, contextHint),
          // Keep the original brief above for fallback/audit. FLUX receives the
          // existing art director's positive specification, not repeated negatives.
          positivePrompt: visualPrompt,
          referenceImage: visualDnaUrl
        }),
        signal: createTimeoutSignal(150000)
      });
      
      let data;
      if (response.headers.get('content-type')?.includes('application/json')) {
        data = await response.json();
      } else {
        throw new Error(`Invalid image response (${response.status})`);
      }

      if (response.ok) {
        devLog('[Orchestrator] Image generation response:', Object.keys(data));
        
        // Handle different response formats from backend:
        // 1. Replicate/Flux returns: { output: "https://..." } (URL)
        // 2. Gemini/Imagen returns: { images: ["base64data..."] } (base64 array)
        // 3. Legacy format: { imageData: "base64data..." }
        let imageData = null;
        
        if (data.output) {
          // URL from Replicate or other provider (can be string, array, or object)
          imageData = data.output;
          devLog('[Orchestrator] Got image from .output field');
        } else if (data.images && data.images.length > 0) {
          // Base64 from Gemini/Imagen - store raw base64
          imageData = data.images[0];
          devLog('[Orchestrator] Got base64 image from Gemini/Imagen');
        } else if (data.imageData) {
          // Legacy format
          imageData = data.imageData;
          devLog('[Orchestrator] Got image from legacy format');
        }
        
        if (imageData) {
          // Save current image to history before replacing
          if (mediaUrls.image) {
            setImageHistory(prev => [...prev.slice(-7), mediaUrls.image]); // Keep last 8 variations
          }
          setMediaUrls(prev => ({ ...prev, image: imageData }));
          mediaUrlsRef.current = { ...mediaUrlsRef.current, image: imageData }; // Sync ref for pipeline reads
          setGenerationProviders(prev => ({ ...prev, visual: data.model || data.source || 'ai' }));
          toast.success('Image created!', { id: 'gen-image' });

          // AUTO-SYNC TO PROJECT
          if (existingProject) {
            const imageAsset = {
              id: `img-${crypto.randomUUID()}`,
              title: `Album Art - ${new Date().toLocaleTimeString()}`,
              type: 'image',
              agent: 'Visual Artist',
              imageUrl: imageData,
              date: new Date().toLocaleDateString(),
              createdAt: new Date().toISOString()
            };
            
            const updatedAssets = [...(existingProject.assets || []), imageAsset];
            await confirmProjectSave(onSaveToProject, {
              ...existingProject,
              assets: updatedAssets,
              mediaUrls: mergeCurrentMedia(existingProject.mediaUrls, { image: imageData }),
              coverImage: formatImageSrc(imageData),
              updatedAt: new Date().toISOString()
            });
            setIsSaved(true);
            devLog('[Orchestrator] Auto-synced image to project library');
          }
          return true;
        } else {
          throw new Error('The image provider returned no artwork. Your previous artwork has not been replaced.');
        }
      } else {
        throw new Error(generationFailureMessage(response.status, data, 'Artwork generation'));
      }
    } catch (err) {
      console.error('[Orchestrator] Image generation error:', err);
      setIsSaved(false);
      lastArtworkErrorRef.current = err.name === 'TimeoutError' || err.name === 'AbortError'
        ? 'Artwork has not been confirmed yet. Check the saved production before retrying; the provider may still be finishing.'
        : err.message || 'Artwork generation failed. Your existing artwork is unchanged.';
      toast.error(lastArtworkErrorRef.current, { id: 'gen-image', duration: 8000 });
      return false;
    } finally {
      setGeneratingMedia(prev => ({ ...prev, image: false }));
    }
  };

  // Explicit creative action, never a substitute for a failed artwork request.
  const tryVideoFrameFallback = async () => {
    const videoUrl = mediaUrls.video || musicVideoUrl;
    if (!videoUrl) {
      toast.error('No image or video available', { id: 'gen-image' });
      return;
    }
    
    toast.loading('Extracting frame from video...', { id: 'gen-image' });
    
    try {
      // Try server-side extraction first
      const headers = await getHeaders();
      const response = await fetch(`${BACKEND_URL}/api/extract-video-frame`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ videoUrl, timestamp: 1 })
      });
      
      if (response.ok) {
        const data = await response.json();
        
        if (data.extractClientSide) {
          // Server says use client-side extraction
          devLog('[Orchestrator] Using client-side frame extraction');
          const frameDataUrl = await extractFrameFromVideo(videoUrl);
          setMediaUrls(prev => ({ ...prev, image: frameDataUrl }));
          mediaUrlsRef.current = { ...mediaUrlsRef.current, image: frameDataUrl };
          toast.success('Frame extracted from video!', { id: 'gen-image' });

          // AUTO-SYNC TO PROJECT
          if (existingProject) {
            const imageAsset = {
              id: `img-${crypto.randomUUID()}`,
              type: 'image',
              url: frameDataUrl,
              name: `Video Frame Cover - ${new Date().toLocaleTimeString()}`,
              createdAt: new Date().toISOString()
            };

            const updatedAssets = [...(existingProject.assets || []), imageAsset];
            await confirmProjectSave(onSaveToProject, {
              ...existingProject,
              assets: updatedAssets,
              mediaUrls: mergeCurrentMedia(existingProject.mediaUrls, { image: frameDataUrl }),
              updatedAt: new Date().toISOString()
            });
            setIsSaved(true);
          }
          return;
        }

        if (data.output || data.imageData) {
          const imageData = data.output || `data:${data.mimeType || 'image/jpeg'};base64,${data.imageData}`;
          setMediaUrls(prev => ({ ...prev, image: imageData }));
          mediaUrlsRef.current = { ...mediaUrlsRef.current, image: imageData };
          toast.success('Frame extracted from video!', { id: 'gen-image' });

          // AUTO-SYNC TO PROJECT
          if (existingProject) {
            const imageAsset = {
              id: `img-${crypto.randomUUID()}`,
              type: 'image',
              url: imageData,
              name: `Video Frame Cover - ${new Date().toLocaleTimeString()}`,
              createdAt: new Date().toISOString()
            };

            const updatedAssets = [...(existingProject.assets || []), imageAsset];
            await confirmProjectSave(onSaveToProject, {
              ...existingProject,
              assets: updatedAssets,
              mediaUrls: mergeCurrentMedia(existingProject.mediaUrls, { image: imageData }),
              updatedAt: new Date().toISOString()
            });
            setIsSaved(true);
          }
          return;
        }
      }
      
      // Fallback to client-side extraction
      devLog('[Orchestrator] Server extraction failed, trying client-side');
      const frameDataUrl = await extractFrameFromVideo(videoUrl);
      setMediaUrls(prev => ({ ...prev, image: frameDataUrl }));
      mediaUrlsRef.current = { ...mediaUrlsRef.current, image: frameDataUrl };
      toast.success('Frame extracted from video!', { id: 'gen-image' });
      
    } catch (err) {
      console.error('[Orchestrator] Frame extraction failed:', err);
      toast.error('Could not extract frame from video', { id: 'gen-image' });
    }
  };

  const handleGenerateVideo = async (directInput = null, { packageAudio } = {}) => {
    // PREVENT DUPLICATE CALLS
    if (generatingMedia.video) return;

    // Reveal the video panel without implicitly buying unrelated audio.
    expandSection('video');

    // Read from ref (not closure) to get the latest state after async pipeline ops
    const latestMedia = mediaUrlsRef.current || mediaUrls;
    const audioSource = packageAudio || latestMedia.mixedAudio || latestMedia.audio;

    if (!audioSource) {
      toast.error(productionPrerequisiteError({ video: true }), { id: 'gen-video', duration: 8000 });
      return false;
    }

    const finalAudioSource = audioSource;

    // Use directInput (if string), outputsRef, current outputs, or auto-synthesize from session context
    const videoPromptText = (typeof directInput === 'string' ? directInput : null)
      || outputsRef.current.video
      || outputs.video
      || `${style || 'cinematic'} music video for "${songIdea || 'original song'}", ${mood || 'energetic'} mood, professional quality`;

    setGeneratingMedia(prev => ({ ...prev, video: true }));

    try {
      const headers = await getHeaders();

      // Clean prompt of AI fluff
      const { content: cleanVideoPrompt } = splitCreativeContent(videoPromptText);
      const videoPrompt = cleanVideoPrompt || videoPromptText;

      // ═══ VISUAL IDENTITY ALIGNMENT ═══
      // Pull the visual description so video matches the album art look exactly
      const visualIdentity = outputsRef.current.visual || outputs.visual || '';
      const { content: cleanVisualIdentity } = splitCreativeContent(visualIdentity);
      const visualIdSnippet = (cleanVisualIdentity || visualIdentity).substring(0, 300);
      const visualMatchDirective = visualIdSnippet 
        ? `\nVISUAL IDENTITY — the video MUST match the album cover art exactly: same color palette, same lighting, same wardrobe, same mood, same setting: ${visualIdSnippet}` 
        : '';

      // ═══ LYRICS-BASED SCENE DESCRIPTIONS ═══
      // Extract verse/chorus sections from lyrics to create scene-by-scene video content
      const lyricsText = outputsRef.current.lyrics || outputs.lyrics || '';
      let lyricsSceneGuide = '';
      if (lyricsText) {
        const sections = lyricsText.match(/\[([^\]]+)\][\s\S]*?(?=\n\[|$)/g);
        if (sections && sections.length > 0) {
          const sceneDescriptions = sections.slice(0, 8).map((section, i) => {
            const labelMatch = section.match(/\[([^\]]+)\]/);
            const label = labelMatch ? labelMatch[1] : `Scene ${i + 1}`;
            const lines = section.replace(/\[[^\]]+\]/, '').trim().split('\n').filter(l => l.trim()).slice(0, 2);
            return `Scene ${i + 1} (${label}): visual matching "${lines.join(' / ')}"`;
          });
          lyricsSceneGuide = '\nSCENE BREAKDOWN (match visuals to lyrics):\n' + sceneDescriptions.join('\n');
        }
      }

      // ═══ USE ACTUAL BEAT DURATION for video length ═══
      const beatDuration = actualBeatDurationRef.current || duration || 60;
      const videoDuration = Math.max(beatDuration, 30); // At least 30 seconds, match beat length

      // ═══ SYNCED PIPELINE: Beat-synced music video ═══
      toast.loading(`Creating ${Math.round(videoDuration)}s music video synced to beat (3-10 min)...`, { id: 'gen-video', duration: 600000 });

      const endpoint = headers['Authorization']
        ? '/api/generate-synced-video'
        : '/api/generate-synced-video-test';

      const resumedVideoJob = packageAudio ? productionVideoJobRef.current : null;
      const response = resumedVideoJob ? null : await fetch(`${BACKEND_URL}${endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({
          audioUrl: finalAudioSource,
          videoPrompt: `${visualDnaUrl || videoDnaUrl ? '100% CLONE ALIGNMENT: The artist in the video MUST look EXACTLY like the reference image — same face, same style, same colors, same identity in EVERY frame. ' : ''}Elite cinematic music video, professional motion design, high-fidelity quality: ${videoPrompt.substring(0, 700)}${visualMatchDirective}${lyricsSceneGuide}`,
          imageUrl: latestMedia.image,
          videoUrl: latestMedia.video,
          referenceImage: visualDnaUrl || videoDnaUrl,
          songTitle: songIdea || 'Untitled',
          style: style || 'cinematic',
          duration: Math.round(videoDuration)
        }),
        signal: createTimeoutSignal(300000)
      });

        if (response && !response.ok) {
          const errData = await response.json().catch(() => ({}));
          if (packageAudio) return { ok: false, error: errData.details || errData.error || `Video request failed (${response.status}).` };
          devWarn('[Orchestrator] Synced video failed, falling back to Veo/Minimax', response.status);
          
          // ═══ FALLBACK: Try Veo/Minimax via /api/generate-video with beat audio ═══
          toast.loading('Generating video clip synced to beat (this takes ~2 min)...', { id: 'gen-video' });
          const fallbackRes = await fetch(`${BACKEND_URL}/api/generate-video`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              prompt: creatorMode === 'creator'
                ? `Short-form social media video, fast-paced editing, bold text overlays, trending format: ${videoPrompt.substring(0, 700)}${visualMatchDirective}${lyricsSceneGuide}`
                : `Elite cinematic music video visual, professional motion design: ${videoPrompt.substring(0, 700)}${visualMatchDirective}${lyricsSceneGuide}`,
              referenceImage: visualDnaUrl || videoDnaUrl,
              referenceVideo: videoDnaUrl,
              durationSeconds: Math.round(videoDuration),
              audioDuration: Math.round(beatDuration),
              audioUrl: finalAudioSource,
              vocalUrl: latestMedia.mixedAudio ? null : (latestMedia.vocals || latestMedia.lyricsVocal)
            }),
            signal: createTimeoutSignal(180000)
          });
          if (fallbackRes.ok) {
            let fbData = await fallbackRes.json();
            // Handle async Veo operations
            if (fbData.status === 'processing' && fbData.operationId) {
              toast.loading('Video rendering in progress...', { id: 'gen-video', duration: 300000 });
              for (let i = 0; i < 60; i++) {
                if (!mountedRef.current) break; // Component unmounted — stop polling
                await new Promise(r => setTimeout(r, 5000));
                try {
                  const statusRes = await fetch(`${BACKEND_URL}/api/video-status/${fbData.operationId}`, { headers });
                  const statusData = await statusRes.json();
                  if (statusData.status === 'completed') { fbData = statusData; break; }
                  if (statusData.status === 'failed') { toast.error(statusData.error || 'Video generation failed', { id: 'gen-video' }); return; }
                  toast.loading(`Video rendering... ${statusData.progress || i}%`, { id: 'gen-video' });
                } catch (pollErr) { console.error('[Orchestrator] Fallback poll error:', pollErr); }
              }
            }
            const fbVideoUrl = fbData.videoUrl || fbData.output || fbData.video;
            if (fbVideoUrl && typeof fbVideoUrl === 'string' && (fbVideoUrl.startsWith('http') || fbVideoUrl.startsWith('blob:'))) {
              setMusicVideoUrl(fbVideoUrl);
              setMediaUrls(prev => ({ ...prev, video: fbVideoUrl }));
              mediaUrlsRef.current = { ...mediaUrlsRef.current, video: fbVideoUrl };
              setOutputs(prev => ({ ...prev, video: prev.video || 'Music video generated from beat sync pipeline' }));
              setGenerationProviders(prev => ({ ...prev, video: fbData.source || 'veo-fallback' }));
              toast.success('Video created! Syncing audio...', { id: 'gen-video' });

              // Auto-mux audio into the video so it's not silent
              const muxAudio = finalAudioSource;
              if (muxAudio) {
                await autoMuxVideoWithAudio(fbVideoUrl, muxAudio, headers);
              }
            } else {
              toast.error('Video generation produced no usable output', { id: 'gen-video' });
            }
          } else {
            toast.error(errData.error || 'Video generation failed', { id: 'gen-video' });
          }
          return;
        }

        const data = resumedVideoJob ? { jobId: resumedVideoJob } : await response.json();

        if (data.jobId) {
          if (packageAudio && !resumedVideoJob) {
            productionVideoJobRef.current = data.jobId;
            await checkpointCurrentProduction({ status: 'running', currentStep: 'video' });
          }
          // Long-form video queued — poll for completion
          devLog('[Orchestrator] Video job started:', data.jobId);
          toast.loading(`Music video rendering... 0%`, { id: 'gen-video', duration: 1200000 });
          const maxPolls = 120; // 120 × 10s = 20 min max
          let jobSuccess = false;
          let jobFinished = false;
          let jobError = '';
          for (let i = 0; i < maxPolls; i++) {
            if (!mountedRef.current) break; // Component unmounted — stop polling
            await new Promise(r => setTimeout(r, 10000)); // Poll every 10s
            try {
              const statusRes = await fetch(`${BACKEND_URL}/api/video-job-status/${data.jobId}`, { headers });
              const statusData = await statusRes.json();
              if (!statusRes.ok || statusData.status === 'not_found') {
                if (statusRes.status >= 500 || statusRes.status === 429) continue;
                if (packageAudio && (statusRes.status === 404 || statusData.status === 'not_found')) productionVideoJobRef.current = null;
                jobError = statusData.message || 'The video job could not be recovered.';
                toast.error(jobError, { id: 'gen-video' });
                jobFinished = true;
                break;
              }
              devLog(`[Orchestrator] Video job poll ${i + 1}:`, statusData.status, statusData.progress);
              if (statusData.status === 'completed' && statusData.videoUrl) {
                videoSoundtrackRef.current = finalAudioSource;
                setMusicVideoUrl(statusData.videoUrl);
                setMediaUrls(prev => ({ ...prev, video: statusData.videoUrl }));
                mediaUrlsRef.current = { ...mediaUrlsRef.current, video: statusData.videoUrl }; // Sync ref for pipeline reads
                if (packageAudio) productionVideoJobRef.current = null;
                setOutputs(prev => ({ ...prev, video: prev.video || 'Music video generated from beat sync pipeline' }));
                setGenerationProviders(prev => ({ ...prev, video: 'synced-music-video' }));
                toast.success('Music video with audio ready.', { id: 'gen-video' });
                jobSuccess = true;
                jobFinished = true;

                // Auto-sync to project
                if (existingProject) {
                  const videoAsset = {
                    id: `vid-${crypto.randomUUID()}`,
                    title: `Music Video - ${new Date().toLocaleTimeString()}`,
                    type: 'video',
                    agent: 'Video Director',
                    videoUrl: statusData.videoUrl,
                    duration: statusData.duration,
                    bpm: statusData.bpm,
                    date: new Date().toLocaleDateString(),
                    createdAt: new Date().toISOString()
                  };
                  const updatedAssets = [...(existingProject.assets || []), videoAsset];
                  await confirmProjectSave(onSaveToProject, { ...existingProject, assets: updatedAssets, mediaUrls: mergeCurrentMedia(existingProject.mediaUrls, { video: statusData.videoUrl }), updatedAt: new Date().toISOString() });
                  setIsSaved(true);
                }
                break;
              }
              if (statusData.status === 'failed') {
                if (packageAudio) productionVideoJobRef.current = null;
                jobError = statusData.error || 'Video generation failed';
                toast.error(jobError, { id: 'gen-video' });
                jobFinished = true;
                break;
              }
              // Still processing — update progress
              toast.loading(`Music video rendering... ${statusData.progress || 0}%`, { id: 'gen-video' });
            } catch (pollErr) {
              console.error('[Orchestrator] Video job poll error:', pollErr);
            }
          }
          if (!jobSuccess && !jobFinished) {
            jobError = 'The video is not confirmed complete. Check the running render before retrying.';
            toast.error(jobError, { id: 'gen-video' });
          }
          return { ok: jobSuccess, error: jobError };
        }

        if (data.videoUrl) {
          // Inline result (30s videos return immediately)
          videoSoundtrackRef.current = finalAudioSource;
          setMusicVideoUrl(data.videoUrl);
          setMediaUrls(prev => ({ ...prev, video: data.videoUrl }));
          mediaUrlsRef.current = { ...mediaUrlsRef.current, video: data.videoUrl }; // Sync ref for pipeline reads
          setOutputs(prev => ({ ...prev, video: prev.video || 'Music video generated from beat sync pipeline' }));
          setGenerationProviders(prev => ({ ...prev, video: 'synced-music-video' }));
          toast.success(`Music video created! (${data.duration || videoDuration}s, ${data.bpm || '?'} BPM)`, { id: 'gen-video' });

          if (existingProject) {
            const videoAsset = {
              id: `vid-${crypto.randomUUID()}`,
              title: `Music Video - ${new Date().toLocaleTimeString()}`,
              type: 'video',
              agent: 'Video Director',
              videoUrl: data.videoUrl,
              duration: data.duration,
              bpm: data.bpm,
              date: new Date().toLocaleDateString(),
              createdAt: new Date().toISOString()
            };
            const updatedAssets = [...(existingProject.assets || []), videoAsset];
            await confirmProjectSave(onSaveToProject, { ...existingProject, assets: updatedAssets, mediaUrls: mergeCurrentMedia(existingProject.mediaUrls, { video: data.videoUrl }), updatedAt: new Date().toISOString() });
            setIsSaved(true);
          }

          // Auto-extract frame if no image
          if (!mediaUrlsRef.current.image) {
            try {
              const frameDataUrl = await extractFrameFromVideo(data.videoUrl);
              setMediaUrls(prev => ({ ...prev, image: frameDataUrl }));
              mediaUrlsRef.current = { ...mediaUrlsRef.current, image: frameDataUrl };
            } catch (e) {
              devLog('[Orchestrator] Auto frame extraction failed:', e);
            }
          }
          return { ok: true };
        }

        // Synced video endpoint returned no usable content — fall back to Veo
        if (packageAudio) return { ok: false, error: 'The synced video provider returned no playable video.' };
        devWarn('[Orchestrator] Synced video endpoint returned no usable output, falling back to Veo');
        toast.loading('Generating video clip (this takes ~2 min)...', { id: 'gen-video' });
        try {
          const veoFb = await fetch(`${BACKEND_URL}/api/generate-video`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              prompt: creatorMode === 'creator'
                ? `Short-form social media video, fast-paced editing: ${videoPrompt.substring(0, 700)}${visualMatchDirective}${lyricsSceneGuide}`
                : `Elite cinematic music video: ${videoPrompt.substring(0, 700)}${visualMatchDirective}${lyricsSceneGuide}`,
              referenceImage: visualDnaUrl || videoDnaUrl,
              referenceVideo: videoDnaUrl,
              durationSeconds: Math.round(videoDuration),
              audioDuration: Math.round(beatDuration),
              audioUrl: finalAudioSource,
              vocalUrl: (mediaUrlsRef.current?.mixedAudio) ? null : (mediaUrlsRef.current?.vocals || mediaUrlsRef.current?.lyricsVocal)
            }),
            signal: createTimeoutSignal(180000)
          });
          if (veoFb.ok) {
            const veoData = await veoFb.json();
            const veoUrl = veoData.videoUrl || veoData.output || veoData.video;
            if (veoUrl) {
              setMusicVideoUrl(veoUrl);
              setMediaUrls(prev => ({ ...prev, video: veoUrl }));
              mediaUrlsRef.current = { ...mediaUrlsRef.current, video: veoUrl };
              setOutputs(prev => ({ ...prev, video: prev.video || 'Music video generated' }));
              setGenerationProviders(prev => ({ ...prev, video: veoData.source || 'veo-fallback' }));
              toast.success('Video created! Syncing audio...', { id: 'gen-video' });
              if (finalAudioSource) await autoMuxVideoWithAudio(veoUrl, finalAudioSource, headers);
              return;
            }
          }
          toast.error('Video generation failed', { id: 'gen-video' });
        } catch {
          toast.error('Video generation failed', { id: 'gen-video' });
        }
        return;
    } catch (err) {
      console.error('[Orchestrator] Video generation error:', err);
      toast.error('Video generation failed', { id: 'gen-video' });
      return { ok: false, error: 'The synced video request could not finish.' };
    } finally {
      setGeneratingMedia(prev => ({ ...prev, video: false }));
    }
  };

  // Create final mix - combines vocals + beat + mixes into mastered audio
  const handleCreateFinalMix = async () => {
    // PREVENT DUPLICATE CALLS
    if (creatingFinalMix) return;

    // Auth required for mixing endpoint
    if (!auth?.currentUser) {
      toast.error('Sign in to create a final mix', { icon: '🔒' });
      return;
    }

    // A "final mix" is a real combination of the vocal and beat. A single
    // source can still be previewed elsewhere, but must not be labeled or saved
    // as a mastered mix.
    // Use refs for latest state — closure mediaUrls may be stale when called from handleGenerate pipeline
    const currentMediaUrls = mediaUrlsRef.current;
    const hasVocals = !!(currentMediaUrls.vocals || currentMediaUrls.lyricsVocal);
    const hasBeat = !!currentMediaUrls.audio;

    if (!hasVocals || !hasBeat) {
      toast.error('A final master requires both a playable beat and playable vocals.');
      return;
    }

    setCreatingFinalMix(true);

    try {
      let finalAudioUrl = null;
      let mixedViaApi = false;
      let mixDurable = true;

      // Always call the mixing endpoint when we have both vocals + beat (dry vocals, clean mix)
      if (hasVocals && hasBeat) {
        toast.loading('Rendering your mix with original stem timing. This may take a few minutes...', { id: 'final-mix' });

        const headers = await getPaidStepHeaders('final-mix');
        const response = await fetch(`${BACKEND_URL}/api/create-final-mix`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            vocalUrl: currentMediaUrls.vocals || currentMediaUrls.lyricsVocal,
            beatUrl: currentMediaUrls.audio,
            style: voiceStyle || 'rapper',
            outputFormat: outputFormat || 'music',
            genre: genre || style,
            vocalVolume: mixVocalVolume,
            beatVolume: mixBeatVolume,
            preset: mixPreset || 'vocal-focus',
            // Automated mix processing flags; every render still requires review.
            beatBpm: parseInt(projectBpm) || null,
            vocalPolish: false,
            tempoSync: false,
            // ID3 metadata for professional export
            title: songIdea || 'Untitled',
            artist: 'Studio Agents AI',
            coverArtUrl: currentMediaUrls.image || null
          }),
          // Auto-tune + tempo sync + mastering is real DSP work and can
          // legitimately run past 2 minutes. A shorter browser timeout was
          // aborting the request while the backend kept processing (and
          // sometimes finished the mix moments later), making the job look
          // like it "fails after ~5 minutes" when vocal generation (up to
          // 5 min) was immediately followed by a too-short 2-min mix abort.
          signal: createTimeoutSignal(600000)
        });

        if (response.ok) {
          const data = await response.json();
          if (!data.mixedAudioUrl) throw new Error('The mixer completed without returning playable master audio.');
          finalAudioUrl = data.mixedAudioUrl;
          mixDurable = data.isDurable !== false;
          mediaDurabilityRef.current.mixedAudio = mixDurable;
          const renderSignature = mixStateSignature(currentMediaUrls, { mixPreset, mixVocalVolume, mixBeatVolume });
          setRenderedMixSignature(renderSignature);
          currentSongSessionRef.current = { ...currentSongSessionRef.current, renderedMixSignature: renderSignature };
          mixedViaApi = true;
          setMediaUrls(prev => ({ ...prev, mixedAudio: finalAudioUrl }));
          mediaUrlsRef.current = { ...mediaUrlsRef.current, mixedAudio: finalAudioUrl }; // Sync ref
          devLog('[FinalMix] Mixed audio created via /api/create-final-mix', data.preset);
        } else {
          const err = await response.json().catch(() => ({}));
          devWarn('[FinalMix] Mixing failed; no master will be saved', err);
          const reason = err.reason || err.details;
          throw new Error(reason ? `${err.error || 'Mix failed'}: ${reason}` : (err.error || 'The mixer could not create a master.'));
        }
      }

      if (!finalAudioUrl) {
        throw new Error('The mixer did not return playable master audio.');
      }

      // Compile all outputs into the creative package
      const finalMix = {
        id: `mix-${crypto.randomUUID()}`,
        title: `${songIdea} - Complete Mix`,
        description: `Creative package for "${songIdea}" — lyrics, beat, visual, and video drafts ready to refine`,
        created: new Date().toISOString(),
        mixedAudioUrl: finalAudioUrl,
        components: {
          lyrics: {
            content: outputs.lyrics,
            agent: AGENTS.find(a => a.id === selectedAgents.lyrics)?.name || 'Ghostwriter',
            vocalUrl: currentMediaUrls.lyricsVocal || null
          },
          audio: {
            content: outputs.audio,
            agent: AGENTS.find(a => a.id === selectedAgents.audio)?.name || 'Beat Maker',
            audioUrl: currentMediaUrls.audio || null,
            mixedAudioUrl: finalAudioUrl || null
          },
          visual: {
            content: outputs.visual,
            agent: AGENTS.find(a => a.id === selectedAgents.visual)?.name || 'Designer',
            imageUrl: currentMediaUrls.image || null
          },
          video: {
            content: outputs.video,
            agent: AGENTS.find(a => a.id === selectedAgents.video)?.name || 'Video Creator',
            videoUrl: musicVideoUrl || currentMediaUrls.video || null,
            musicVideoUrl: musicVideoUrl || null,
            isSynced: !!musicVideoUrl
          }
        },
        settings: { language, style, model, bpm: projectBpm, musicVideoUrl: musicVideoUrl || null }
      };

      setFinalMixPreview(finalMix);

      // Auto-save final mix to project
      const saveFunc = onSaveToProject || (() => devWarn('[FinalMix] No save callback'));
      if (existingProject && finalAudioUrl && mixDurable) {
        const mixAsset = {
          id: `mix-${crypto.randomUUID()}`,
          title: `${songIdea || 'Untitled'} - Master Mix`,
          type: 'mix',
          agent: 'Final Mix',
          content: `Master mix: vocals + beat${musicVideoUrl ? ' + music video' : ''}`,
          audioUrl: finalAudioUrl,
          mimeType: 'audio/mpeg',
          version: 1,
          settings: {
            voiceStyle: voiceStyle || 'rapper',
            outputFormat: outputFormat || 'music',
            genre: genre || style,
            hasMusicVideo: !!musicVideoUrl
          },
          createdAt: new Date().toISOString()
        };

        // Preserve previous masters as takes; only the current master pointer changes.
        const existingAssets = existingProject.assets || [];
        await confirmProjectSave(saveFunc, {
          ...existingProject,
          assets: [mixAsset, ...existingAssets],
          mediaUrls: mergeCurrentMedia(existingProject.mediaUrls, { mixedAudio: finalAudioUrl }),
          updatedAt: new Date().toISOString()
        });
        setIsSaved(true);
        devLog('[FinalMix] Auto-saved master mix to project');
      }

      if (!mixDurable) {
        setIsSaved(false);
        toast.error('Master rendered but not saved to the cloud. Download it now and retry saving.', { id: 'final-mix' });
        return;
      }
      toast.success(
        mixedViaApi ? 'Master mix ready!' : 'The production package is ready.',
        { id: 'final-mix' }
      );
      return true;
    } catch (err) {
      console.error('Final mix error:', err);
      toast.error(err.message || 'Failed to create final mix', { id: 'final-mix' });
    } finally {
      setCreatingFinalMix(false);
    }
  };

  // Generate professional image to video sync by syncing audio with video content
  const handleGenerateProfessionalMusicVideo = async () => {
    // PREVENT DUPLICATE CALLS
    if (generatingMusicVideo) return;

    // Auth required for synced video endpoint
    if (!auth?.currentUser) {
      toast.error('Sign in to create synced music videos', { icon: '🔒' });
      return;
    }

    if (!mediaUrls.audio || (!outputs.video && !mediaUrls.image && !mediaUrls.video && !visualDnaUrl && !videoDnaUrl)) {
      toast.error('Need beat audio and a video concept or image to sync');
      return;
    }

    setGeneratingMusicVideo(true);
    toast.loading('🎬 Syncing audio with video beats (~2-3 min)...', { id: 'prof-video' });

    try {
      const headers = await getHeaders();
      
      // Use test endpoint if not authenticated, production if authenticated
      const endpoint = headers['Authorization'] 
        ? '/api/generate-synced-video' 
        : '/api/generate-synced-video-test';
      
      // Send request to generate synced music video
      const response = await fetch(`${BACKEND_URL}${endpoint}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...headers
        },
        body: JSON.stringify({
          audioUrl: mediaUrls.mixedAudio || mediaUrls.audio, // Prefer mixed vocal+beat
          videoPrompt: `${visualDnaUrl || videoDnaUrl ? '100% CLONE ALIGNMENT: The artist in the video MUST look EXACTLY like the reference image — same face, same style, same colors, same identity in EVERY frame. ' : ''}${outputs.video || `A high-fidelity cinematic music video for a ${style} song`}`,
          imageUrl: mediaUrls.image,
          videoUrl: mediaUrls.video,
          referenceImage: visualDnaUrl || videoDnaUrl,
          songTitle: songIdea || 'Untitled',
          style: style || 'cinematic',
          duration: structure === 'Extended' ? 180 : (structure === 'Radio Edit' ? 150 : (structure === 'Full Song' ? 90 : 60)) // Sync video duration to structure
        })
      });

      const data = await response.json();

      if (response.ok) {
        if (data.videoUrl) {
          setMusicVideoUrl(data.videoUrl);
          setMediaUrls(prev => ({ ...prev, video: data.videoUrl }));
          mediaUrlsRef.current = { ...mediaUrlsRef.current, video: data.videoUrl };
          setOutputs(prev => ({ ...prev, video: prev.video || 'Professional synced music video generated' }));
          // Update final mix with music video
          if (finalMixPreview) {
            setFinalMixPreview(prev => ({
              ...prev,
              musicVideoUrl: data.videoUrl,
              musicVideoGenerated: true,
              bpm: data.bpm,
              beatCount: data.beats
            }));
          }
          toast.success(`🎬 Video created! Syncing audio...`, { id: 'prof-video' });

          // Auto-mux audio into video so it's not silent
          const muxAudio = mediaUrlsRef.current.mixedAudio || mediaUrlsRef.current.audio;
          if (muxAudio) {
            await autoMuxVideoWithAudio(data.videoUrl, muxAudio, headers);
            toast.success('🎬 Music video with audio ready!', { id: 'prof-video' });
          } else {
            toast.success(`🎬 Video created (${data.duration}s) — generate a beat to add audio`, { id: 'prof-video' });
          }
        } else if (data.jobId) {
          // Long-form video queued — poll for completion
          toast.loading(`🎬 Video rendering... 0%`, { id: 'prof-video', duration: 1200000 });
          devLog('[Orchestrator] Professional video job started:', data.jobId);
          const maxPolls = 120;
          let jobSuccess = false;
          let jobFinished = false;
          for (let i = 0; i < maxPolls; i++) {
            if (!mountedRef.current) break; // Component unmounted — stop polling
            await new Promise(r => setTimeout(r, 10000));
            try {
              const statusRes = await fetch(`${BACKEND_URL}/api/video-job-status/${data.jobId}`, { headers });
              const statusData = await statusRes.json();
              if (!statusRes.ok || statusData.status === 'not_found') {
                toast.error(statusData.message || 'Video job could not be recovered. Any charged credits were returned.', { id: 'prof-video' });
                jobFinished = true;
                break;
              }
              devLog(`[Orchestrator] Prof video poll ${i + 1}:`, statusData.status, statusData.progress);
              if (statusData.status === 'completed' && statusData.videoUrl) {
                setMusicVideoUrl(statusData.videoUrl);
                setMediaUrls(prev => ({ ...prev, video: statusData.videoUrl }));
                mediaUrlsRef.current = { ...mediaUrlsRef.current, video: statusData.videoUrl };
                setOutputs(prev => ({ ...prev, video: prev.video || 'Professional synced music video generated' }));
                if (finalMixPreview) {
                  setFinalMixPreview(prev => ({
                    ...prev,
                    musicVideoUrl: statusData.videoUrl,
                    musicVideoGenerated: true,
                    bpm: statusData.bpm || data.bpm,
                    beatCount: statusData.beats || data.beats
                  }));
                }
                toast.success(`🎬 Video created! Syncing audio...`, { id: 'prof-video' });

                // Auto-mux audio into video
                const muxAudio = mediaUrlsRef.current.mixedAudio || mediaUrlsRef.current.audio;
                if (muxAudio) {
                  await autoMuxVideoWithAudio(statusData.videoUrl, muxAudio, headers);
                  toast.success('🎬 Music video with audio ready!', { id: 'prof-video' });
                }
                jobSuccess = true;
                jobFinished = true;
                break;
              } else if (statusData.status === 'failed') {
                toast.error(`❌ Video rendering failed: ${statusData.error || 'Unknown error'}`, { id: 'prof-video' });
                jobFinished = true;
                break;
              } else {
                const pct = statusData.progress || Math.round((i / maxPolls) * 100);
                toast.loading(`🎬 Video rendering... ${pct}%`, { id: 'prof-video' });
              }
            } catch (pollErr) {
              devWarn('[Orchestrator] Prof video poll error:', pollErr);
            }
          }
          if (!jobSuccess && !jobFinished) {
            toast.error('❌ Video rendering timed out. Check back later.', { id: 'prof-video' });
          }
        }
      } else if (response.status === 503) {
        toast.error('❌ Video API not configured', { id: 'prof-video' });
      } else {
        toast.error(`❌ ${data.error || 'Video sync failed'}`, { id: 'prof-video' });
      }
    } catch (err) {
      console.error('Music video sync error:', err);
      toast.error('❌ Image to video generation failed', { id: 'prof-video' });
    } finally {
      setGeneratingMusicVideo(false);
    }
  };

  // Download handler
  const handleDownload = async (slot) => {
    const output = outputs[slot];
    if (!output && !mediaUrls[slot === 'visual' ? 'image' : slot === 'lyrics' ? 'vocals' : slot]) return;

    const slotConfig = GENERATOR_SLOTS.find(s => s.key === slot);
    const baseName = songIdea || 'media';

    // Download text description
    if (output) {
      const textToDownload = typeof output === 'string' ? output : JSON.stringify(output, null, 2);
      const blob = new Blob([textToDownload], { type: 'text/plain' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${baseName}-${slotConfig?.title || slot}.txt`;
      a.click();
      URL.revokeObjectURL(url);
    }

    // Download media file if available
    const mediaMap = {
      audio: mediaUrls.audio,
      visual: mediaUrls.image,
      video: mediaUrls.video,
      lyrics: mediaUrls.vocals || mediaUrls.lyricsVocal
    };
    const mediaUrl = mediaMap[slot];

    if (mediaUrl) {
      let formattedUrl = mediaUrl;
      if (slot === 'visual') formattedUrl = formatImageSrc(mediaUrl);
      if (slot === 'audio') formattedUrl = formatAudioSrc(mediaUrl);
      if (slot === 'video') formattedUrl = formatVideoSrc(mediaUrl);
      if (slot === 'lyrics') formattedUrl = formatAudioSrc(mediaUrl); // Vocals are audio

      try {
        toast.loading('Preparing download...', { id: `dl-${slot}` });
        const fileName = await downloadVerifiedMedia(formattedUrl, `${baseName}-${slot}`);
        toast.success(`Download started: ${fileName}`, { id: `dl-${slot}` });
      } catch (error) {
        devWarn('[Orchestrator] Media download failed:', error);
        toast.error(`Media download failed: ${error.message}.${output ? ' The text download was requested separately.' : ''} Retry when the media is available.`, { id: `dl-${slot}`, duration: 9000 });
        return;
      }
    } else if (output) {
      toast.success('Saved text file', { id: `dl-${slot}` });
    }

    // For video: also download a JSON metadata file with all project info
    if (slot === 'video' && mediaUrl) {
      const metadata = {
        title: songIdea || 'Untitled',
        createdAt: new Date().toISOString(),
        genre: style || genre || 'Unknown',
        bpm: projectBpm || null,
        duration: duration || null,
        language: language || 'English',
        mood: mood || null,
        structure: structure || null,
        voiceStyle: voiceStyle || null,
        videoUrl: mediaUrl,
        audioUrl: mediaUrls.mixedAudio || mediaUrls.audio || null,
        imageUrl: mediaUrls.image || null,
        vocalsUrl: mediaUrls.vocals || mediaUrls.lyricsVocal || null,
        musicVideoUrl: musicVideoUrl || null,
        lyrics: outputs.lyrics || null,
        beatDescription: outputs.audio || null,
        visualConcept: outputs.visual || null,
        videoDescription: outputs.video || null,
        agents: {
          lyrics: selectedAgents.lyrics || null,
          audio: selectedAgents.audio || null,
          visual: selectedAgents.visual || null,
          video: selectedAgents.video || null
        }
      };
      const jsonBlob = new Blob([JSON.stringify(metadata, null, 2)], { type: 'application/json' });
      const jsonUrl = URL.createObjectURL(jsonBlob);
      const jsonLink = document.createElement('a');
      jsonLink.href = jsonUrl;
      jsonLink.download = `${baseName}-project-metadata.json`;
      // Small delay so browser doesn't block multiple downloads
      setTimeout(() => { jsonLink.click(); URL.revokeObjectURL(jsonUrl); }, 500);
    }
  };

  // Download the final mixed master (vocal + beat combined)
  const handleDownloadMasterMix = async () => {
    const mixUrl = mediaUrls.mixedAudio || finalMixPreview?.mixedAudioUrl;
    if (!mixUrl) {
      toast.error('No master mix available — create a final mix first', { id: 'orch-need-mix' });
      return;
    }
    try {
      toast.loading('Preparing download...', { id: 'dl-master' });
      const fileName = await downloadVerifiedMedia(mixUrl, `${songIdea || 'master'}-final-mix`);
      toast.success(`Download started: ${fileName}`, { id: 'dl-master' });
    } catch (error) {
      devWarn('[DownloadMaster] Error:', error);
      toast.error(`Master download failed: ${error.message}. Retry when the media is available.`, { id: 'dl-master', duration: 9000 });
    }
  };

  // ═══════════════════════════════════════════════════════════════════
  // EXPORT ALL — Download complete project as ZIP bundle
  // Includes: master mix, beat, vocals, cover art, video, lyrics, metadata
  // ═══════════════════════════════════════════════════════════════════
  const handleExportAll = async () => {
    const assets = [];
    const baseName = (songIdea || 'project').replace(/[^a-zA-Z0-9 _-]/g, '').substring(0, 50);
    toast.loading('Preparing project export...', { id: 'export-all' });

    try {
      const bundle = await collectProjectExport({
        'Master Mix': mediaUrls.mixedAudio || finalMixPreview?.mixedAudioUrl,
        Beat: mediaUrls.audio, Vocals: mediaUrls.vocals || mediaUrls.lyricsVocal,
        'Cover Art': mediaUrls.image, 'Music Video': musicVideoUrl || mediaUrls.video,
      }, baseName);
      assets.push(...bundle.assets);

      // Lyrics text file
      if (outputs.lyrics) {
        const lyricsBlob = new Blob([outputs.lyrics], { type: 'text/plain' });
        assets.push({ name: `${baseName} - Lyrics.txt`, blob: lyricsBlob });
      }

      // Project metadata JSON
      const metadata = {
        project: songIdea,
        exportedAt: new Date().toISOString(),
        outputs,
        settings: { language, style, model, bpm: projectBpm, duration, genre, voiceStyle, outputFormat, songStructure },
        agents: selectedAgents,
        mediaFiles: Object.fromEntries(bundle.assets.map(({ role, name }) => [role, name]))
      };
      const metadataBlob = new Blob([JSON.stringify(metadata, null, 2)], { type: 'application/json' });
      assets.push({ name: `${baseName} - Project.json`, blob: metadataBlob });

      if (assets.length <= 1) {
        toast.error('No assets to export — generate content first', { id: 'export-all' });
        return;
      }
      bundle.manifest.files.push(...assets.filter(item => /\.(txt|json)$/.test(item.name)).map(item => ({ name: item.name, mimeType: item.blob.type, bytes: item.blob.size, status: 'exported' })));
      assets.push({ name: 'manifest.json', blob: new Blob([JSON.stringify(bundle.manifest, null, 2)], { type: 'application/json' }) });

      // Media is already compressed; store it as-is (level 0) so the export is instant.
      const { zipSync } = await import('fflate');
      const entries = {};
      for (const asset of assets) {
        const data = new Uint8Array(await asset.blob.arrayBuffer());
        const compressible = /\.(txt|json)$/i.test(asset.name);
        entries[asset.name] = [data, { level: compressible ? 6 : 0 }];
      }
      const zipBlob = new Blob([zipSync(entries)], { type: 'application/zip' });
      const zipUrl = URL.createObjectURL(zipBlob);
      const a = document.createElement('a');
      a.href = zipUrl;
      a.download = `${baseName} - Complete Project.zip`;
      a.click();
      URL.revokeObjectURL(zipUrl);

      toast.success(`Exported ${assets.length} files as ZIP!`, { id: 'export-all' });
    } catch (err) {
      console.error('[ExportAll] Error:', err);
      toast.error(err.message || 'Export failed. No complete bundle was downloaded.', { id: 'export-all', duration: 8000 });
    }
  };

  // ═══════════════════════════════════════════════════════════════════
  // DISTRIBUTION — Push to SoundCloud & generate share links
  // ═══════════════════════════════════════════════════════════════════
  const handleDownloadStemsPack = async () => {
    const beatUrl = mediaUrls.audio;
    const vocalsUrl = mediaUrls.vocals || mediaUrls.lyricsVocal;
    const masterUrl = mediaUrls.mixedAudio || finalMixPreview?.mixedAudioUrl;
    if (!beatUrl && !vocalsUrl && !masterUrl) {
      toast.error('Generate a beat, vocals, or mix first', { id: 'stems-pack' });
      return;
    }
    toast.loading('Preparing WAV stems for DAW import...', { id: 'stems-pack' });
    try {
      const headers = await getHeaders();
      const projectName = (songIdea || 'Studio Project').replace(/[^a-zA-Z0-9 _-]/g, '').substring(0, 50);
      const response = await fetch(BACKEND_URL + '/api/export-stems-zip', {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ beatUrl, vocalsUrl, masterUrl, projectName, bpm: projectBpm }),
        signal: createTimeoutSignal(300000)
      });
      if (!response.ok) {
        const errData = await response.json().catch(() => ({}));
        throw new Error([errData.error || ('Server error ' + response.status), errData.failedFiles?.join(', ')].filter(Boolean).join(' — '));
      }
      const blob = await response.blob();
      if (!blob.size || !/application\/zip/i.test(blob.type)) throw new Error('The server did not return a valid stems archive');
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = projectName + ' - Stems Pack.zip';
      a.click();
      URL.revokeObjectURL(url);
      const alignment = response.headers.get('X-Studio-Stem-Alignment');
      if (alignment === 'unverified') {
        toast('Stems Pack downloaded. Check alignment against the master when importing.', { id: 'stems-pack', duration: 8000 });
      } else {
        const message = alignment === 'corrected' || alignment === 'already-aligned'
          ? 'Stems Pack ready. Import all tracks at the same start point.'
          : 'Stems Pack ready to import into your DAW.';
        toast.success(message, { id: 'stems-pack', duration: 6000 });
      }
    } catch (err) {
      devWarn('[StemsPack] Error:', err.message);
      toast.error('Stems export failed: ' + err.message, { id: 'stems-pack' });
    }
  };

  const handleDistributeToSoundCloud = async () => {
    const mixUrl = mediaUrls.mixedAudio || finalMixPreview?.mixedAudioUrl;
    if (!mixUrl) {
      toast.error('Create a final mix first before distributing', { icon: '🎚️' });
      return;
    }
    if (!auth?.currentUser) {
      toast.error('Sign in to distribute your track', { icon: '🔒' });
      return;
    }

    setDistributing('soundcloud');
    toast.loading('Uploading to SoundCloud...', { id: 'sc-upload' });

    try {
      const headers = await getHeaders();
      const response = await fetch(`${BACKEND_URL}/api/distribute/soundcloud`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          audioUrl: mixUrl,
          title: songIdea || 'Untitled Track',
          description: `${songIdea || 'Track'} — Created with Studio Agents AI\n\n${(outputs.lyrics || '').substring(0, 500)}`,
          genre: genre || style || 'Hip-hop & Rap',
          tags: [genre, style, 'studioagents', 'ai', 'music'].filter(Boolean),
          artwork_url: mediaUrls.image || null,
          sharing: 'public'
        })
      });

      const data = await response.json();

      if (response.ok && data.success) {
        toast.success('Track uploaded to SoundCloud! 🔊', { id: 'sc-upload', duration: 5000 });
        setShareLink(prev => ({ ...prev, soundcloud: data.trackUrl }));
        // Open in new tab
        window.open(data.trackUrl, '_blank', 'noopener');
      } else {
        // Show setup instructions if SoundCloud isn't configured
        if (response.status === 503) {
          toast.error('SoundCloud not connected — configure in Settings', { id: 'sc-upload', duration: 5000 });
        } else {
          toast.error(data.error || 'SoundCloud upload failed', { id: 'sc-upload' });
        }
      }
    } catch (err) {
      console.error('[SoundCloud] Upload error:', err);
      toast.error('Failed to upload to SoundCloud', { id: 'sc-upload' });
    } finally {
      setDistributing(null);
    }
  };

  const handleCreateShareLink = async () => {
    const mixUrl = mediaUrls.mixedAudio || finalMixPreview?.mixedAudioUrl;
    if (!mixUrl) {
      toast.error('Create a final mix first', { icon: '🎚️' });
      return;
    }
    if (!auth?.currentUser) {
      toast.error('Sign in to share your track', { icon: '🔒' });
      return;
    }

    setDistributing('share');
    toast.loading('Generating share link...', { id: 'share-link' });

    try {
      const headers = await getHeaders();
      const response = await fetch(`${BACKEND_URL}/api/distribute/share-link`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          audioUrl: mixUrl,
          title: songIdea || 'Untitled Track',
          artist: 'Studio Agents AI',
          coverArtUrl: mediaUrls.image || null,
          projectId: existingProject?.id || null
        })
      });

      const data = await response.json();

      if (response.ok && data.success) {
        setShareLink(data);
        // Copy to clipboard
        try {
          await navigator.clipboard.writeText(data.shareUrl);
          toast.success('Share link copied to clipboard! 🔗', { id: 'share-link', duration: 4000 });
        } catch {
          toast.success('Share link created!', { id: 'share-link' });
        }
      } else {
        toast.error(data.error || 'Failed to create share link', { id: 'share-link' });
      }
    } catch (err) {
      console.error('[ShareLink] Error:', err);
      toast.error('Failed to create share link', { id: 'share-link' });
    } finally {
      setDistributing(null);
    }
  };

  // Delete handler
  const handleDelete = (slot) => {
    setOutputs(prev => ({ ...prev, [slot]: null }));
    // Update ref too
    outputsRef.current[slot] = null;
    // Clear A&R grade for this slot
    setArGrades(prev => ({ ...prev, [slot]: null }));

    if (slot === 'audio') setMediaUrls(prev => ({ ...prev, audio: null }));
    if (slot === 'visual') {
      setMediaUrls(prev => ({ ...prev, image: null }));
      mediaUrlsRef.current = { ...mediaUrlsRef.current, image: null };
      setImageHistory([]);
    }
    if (slot === 'video') {
      setMediaUrls(prev => ({ ...prev, video: null }));
      mediaUrlsRef.current = { ...mediaUrlsRef.current, video: null };
      setMusicVideoUrl(null);
    }
    if (slot === 'audio') {
      mediaUrlsRef.current = { ...mediaUrlsRef.current, audio: null };
    }
    if (slot === 'lyrics') {
      setMediaUrls(prev => ({ ...prev, vocals: null, lyricsVocal: null, mixedAudio: null }));
      mediaUrlsRef.current = { ...mediaUrlsRef.current, vocals: null, lyricsVocal: null, mixedAudio: null };
    }
    if (slot === 'audio' || slot === 'lyrics') {
      setFinalMixPreview(null);
      setActivePerformance(null);
      setRenderedMixSignature('');
      currentSongSessionRef.current = { ...currentSongSessionRef.current, performance: null, renderedMixSignature: '' };
      setMediaUrls(prev => ({ ...prev, mixedAudio: null }));
      mediaUrlsRef.current = { ...mediaUrlsRef.current, mixedAudio: null };
    }
    toast.success('Deleted');
  };

  // Edit handler
  const handleEdit = (slot, newText) => {
    setOutputs(prev => ({ ...prev, [slot]: newText }));
    // Update ref immediately so media generation uses the edited text
    outputsRef.current[slot] = newText;
    setIsSaved(false);
    toast('Text updated locally. Save your project to keep the edit.');
  };

  // One awaited save path serves explicit save, project switching and regeneration.
  const handleCreateProject = async ({ automatic = false, agentSelection = selectedAgents, alternateTake = unsavedAlternateVocal } = {}) => {
    if (savingProjectRef.current) return false;
    const outputs = outputsRef.current;
    const mediaUrls = mediaUrlsRef.current;
    devLog('[Orchestrator] handleCreateProject called');
    devLog('[Orchestrator] existingProject:', existingProject?.id);
    devLog('[Orchestrator] outputs:', JSON.stringify(outputs, null, 2));
    devLog('[Orchestrator] mediaUrls:', JSON.stringify(mediaUrls, null, 2));
    devLog('[Orchestrator] selectedAgents:', JSON.stringify(selectedAgents, null, 2));
    devLog('[Orchestrator] songIdea:', songIdea);
    devLog('[Orchestrator] projectName:', projectName);
    
    // Check if there's any content to save
    const hasContent = Object.values(outputs).some(o => o !== null);
    const hasMedia = Object.values(mediaUrls).some(m => m !== null);
    devLog('[Orchestrator] hasContent:', hasContent, 'hasMedia:', hasMedia);
    
    if (!hasContent && !hasMedia) {
      toast.error('No content to save! Generate some content first.', { id: 'orch-save-empty' });
      return false;
    }
    
    const assets = [];
    
    GENERATOR_SLOTS.forEach(slot => {
      const outputContent = outputs[slot.key];
      devLog('[Orchestrator] Processing slot:', slot.key, 'output:', typeof outputContent === 'string' ? outputContent.substring(0, 50) : outputContent);
      if (outputContent) {
        const agent = AGENTS.find(a => a.id === selectedAgents[slot.key]);
        // Safely get content as string
        let contentStr = typeof outputContent === 'string' ? outputContent : JSON.stringify(outputContent);
        
        // Clean lyrics before saving to project library
        if (slot.key === 'lyrics') {
          const { content: cleanLyrics } = splitCreativeContent(contentStr);
          if (cleanLyrics) contentStr = cleanLyrics;
        }

        const asset = {
          id: `${slot.key}-${crypto.randomUUID()}`,
          title: slot.title,
          type: slot.key,
          agent: agent?.name || slot.subtitle,
          content: contentStr,
          snippet: contentStr.substring(0, 100),
          audioUrl: slot.key === 'audio' ? (mediaUrls.audio || null) : null,
          imageUrl: slot.key === 'visual' ? (formatImageSrc(mediaUrls.image) || null) : null,
          videoUrl: slot.key === 'video' ? (mediaUrls.video || null) : null,
          date: new Date().toLocaleDateString(),
          createdAt: new Date().toISOString(),
          color: `agent-${(slot.color || '').replace('#', '')}`
        };
        devLog('[Orchestrator] Created asset:', asset.id, asset.title);
        assets.push(asset);
      }
    });
    
    devLog('[Orchestrator] Total assets created:', assets.length);

    // ADDED: Add Music Video (High Fidelity Sync) if exists
    if (musicVideoUrl) {
      const videoAsset = {
        id: `mvideo-${crypto.randomUUID()}`,
        title: 'Professional Music Video',
        type: 'video', // StudioView recognizes 'video'
        agent: 'Orchestrator Sync',
        content: `Professional synced production for "${songIdea}"`,
        videoUrl: formatVideoSrc(musicVideoUrl),
        date: new Date().toLocaleDateString(),
        createdAt: new Date().toISOString(),
        isPremium: true,
        color: 'agent-ec4899' // Pinkish
      };
      devLog('[Orchestrator] Adding high-fidelity music video asset');
      assets.push(videoAsset);
    }

    // ADDED: Add Final Mix if exists
    const selectedMasterUrl = authoritativeMaster(mediaUrls, finalMixPreview);
    if (selectedMasterUrl) {
      const mixAsset = {
        id: `fmix-${crypto.randomUUID()}`,
        title: 'Full Production Master',
        type: 'master',
        agent: 'Studio Orchestrator',
        content: typeof finalMixPreview === 'string' ? finalMixPreview : JSON.stringify(finalMixPreview || { mixedAudioUrl: selectedMasterUrl }),
        audioUrl: formatAudioSrc(selectedMasterUrl),
        metadata: { role: 'master', performanceId: activePerformance?.id || null,
          vocalUrl: mediaUrls.vocals || mediaUrls.lyricsVocal || null, instrumentalUrl: mediaUrls.audio || null },
        videoUrl: formatVideoSrc(musicVideoUrl || mediaUrls.video),
        imageUrl: formatImageSrc(mediaUrls.image),
        date: new Date().toLocaleDateString(),
        createdAt: new Date().toISOString(),
        color: 'agent-4f46e5' // Indigo
      };
      devLog('[Orchestrator] Adding final mix master asset');
      assets.push(mixAsset);
    }
    
    // Use existing project ID if updating, otherwise create new
    const projectId = existingProject?.id || (newProductionProjectIdRef.current ||= productionJobIdRef.current || crypto.randomUUID());
    
    const project = projectWithCurrentVocal({
      id: projectId,
      name: projectName || existingProject?.name || songIdea || 'Untitled Project',
      songIdea: songIdea, // Preserve the prompt/idea separately
      description: `Created with Studio Orchestrator: "${songIdea}"`,
      category: existingProject?.category || 'Music',
      language,
      style,
      model,
      referenceSongUrl: referenceSongUrl || null,
      vocalQuality: vocalQuality || 'standard',
      elevenLabsVoiceId: elevenLabsVoiceId || null,
      bpm: projectBpm,
      structure,
      duration,
      musicalBars: bars,
      useBars,
      date: existingProject?.date || new Date().toLocaleDateString(),
      createdAt: existingProject?.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      agents: Object.values(agentSelection).filter(Boolean).map(id => {
        const agent = AGENTS.find(a => a.id === id);
        return agent?.name || id;
      }),
      assets,
      outputs,
      songSession: currentSongSessionRef.current,
      mediaUrls: { ...mediaUrls },
      ...(existingProject?.sessionState ? { sessionState: existingProject.sessionState } : {}),
      coverImage: formatImageSrc(mediaUrls.image) || existingProject?.coverImage || null
    }, generatedVocalAssetRef.current, `vocal-${currentSongSessionRef.current?.performance?.id || crypto.randomUUID()}`, existingProject?.mediaUrls);
    
    devLog('[Orchestrator] Project object:', JSON.stringify({
      id: project.id,
      name: project.name,
      assetCount: project.assets.length,
      assetTypes: project.assets.map(a => a.type)
    }, null, 2));
    
    // Choose the callback: StudioView usually passes onSaveToProject for updates
    // and onCreateProject for initial creation.
    const isUpdate = !!existingProject?.id;
    const saveCallback = isUpdate ? (onSaveToProject || onCreateProject) : (onCreateProject || onSaveToProject);
    
    if (saveCallback) {
      devLog('[Orchestrator] Calling save callback with project');
      savingProjectRef.current = true;
      setIsSavingProject(true);
      toast.loading('Saving your project to cloud…', { id: 'orch-project-save' });
      try {
        const snapshot = alternateTake ? projectWithAlternateVocal(existingProject || project, alternateTake) : project;
        await confirmProjectSave(payload => saveCallback(payload, { selectInitial: !automatic }), snapshot, agentSelection);
        if (alternateTake && mountedRef.current) setUnsavedAlternateVocal(null);
        toast.success(alternateTake ? 'Alternate saved. Open Project Canvas → Listen to your takes.'
          : automatic ? `Vocal saved to "${project.name}".` : `Saved ${project.assets.length} assets to "${project.name}"!`, { id: 'orch-project-save' });
        if (!mountedRef.current) return true;
        // Mark as saved so exit check won't prompt
        setIsSaved(true);
        if (mediaUrlsRef.current.image && pipelineStepsRef.current.some(step => step.id === 'image' && step.status === 'error')) {
          updatePipelineStep('image', 'done');
        }
        // Show save confirmation with option to preview
        if (!automatic) {
          setShowCreateProject(false);
          setShowSaveConfirm(true);
        }
        return true; // Don't close immediately - let user choose to preview or close
      } catch (err) {
        console.error('[Orchestrator] save callback error:', err);
        setIsSaved(false);
        toast.error(err.message || 'Cloud save failed. Your work is still open.', { id: 'orch-project-save', duration: 8000 });
        return false;
      } finally {
        savingProjectRef.current = false;
        setIsSavingProject(false);
      }
    } else {
      devWarn('[Orchestrator] No save callback (onSaveToProject/onCreateProject) provided!');
      toast.error('Save failed - no backend connection', { id: 'orch-save-fail' });
    }
    
    return false;
  };

  // Keep ref in sync so saveAndGenerate always calls latest version
  handleCreateProjectRef.current = handleCreateProject;

  const songVocalUrl = mediaUrls.vocals || mediaUrls.lyricsVocal;
  const vocalPlaybackSrc = useMemo(() => formatAudioSrc(songVocalUrl), [songVocalUrl]);
  const vocalMetadata = useSongAudioMetadata(isOpen ? vocalPlaybackSrc : null);
  const masterMetadata = useSongAudioMetadata(isOpen ? mediaUrls.mixedAudio : null);
  const audioReview = {
    vocalIssue: songVocalUrl ? songAudioIssue(vocalMetadata, { minDuration: outputFormat === 'music' ? 3 : 0 }) : '',
    masterIssue: mediaUrls.mixedAudio ? songAudioIssue(masterMetadata) : '',
  };
  if (!audioReview.masterIssue && mediaUrls.mixedAudio && renderedMixSignature &&
      renderedMixSignature !== 'provider-original' &&
      renderedMixSignature !== mixStateSignature(mediaUrls, { mixPreset, mixVocalVolume, mixBeatVolume })) {
    audioReview.masterIssue = 'This saved mix uses earlier settings.';
  }
  if (!audioReview.masterIssue && mediaUrls.mixedAudio && renderedMixSignature === 'provider-original' && activePerformance &&
      (activePerformance.masterUrl !== mediaUrls.mixedAudio ||
       activePerformance.vocalUrl !== songVocalUrl ||
       activePerformance.instrumentalUrl !== mediaUrls.audio)) {
    audioReview.masterIssue = 'This master does not match the current vocal and accompaniment.';
  }
  const currentDelivery = deliveryReadiness(outputs, mediaUrls, selectedAgents, !quickMode || quickOutcome !== 'song-draft', audioReview);
  const stageLabels = { lyrics: 'Lyrics', audio: 'Beat', vocals: 'Vocals', master: 'Mix', visual: 'Artwork', video: 'Video' };
  const stageIcons = { lyrics: '📝', audio: '🎵', vocals: '🎤', master: '🎛️', visual: '🎨', video: '🎬' };
  const orderedStages = ['lyrics', 'audio', 'vocals', 'master', 'visual', 'video'].filter(key => currentDelivery.selected.includes(key));
  const advancedJourneyStages = [
    { id: 'brief', label: 'Brief', complete: Boolean(songIdea) },
    ...orderedStages.map(key => ({ id: key, label: stageLabels[key], complete: currentDelivery.ready[key] }))
  ];
  const quickJourney = quickSongJourney({ outcome: quickOutcome, idea: songIdea, lyrics: outputs.lyrics, media: mediaUrls, audioReview });
  const quickBriefSettings = quickBriefPreferences(songIdea, ALL_LANGUAGES);
  const journeyStages = quickMode ? quickJourney.stages : advancedJourneyStages;
  const nextJourneyStage = quickMode ? quickJourney.next : journeyStages.find((stage) => !stage.complete)?.id || 'finish';
  const journeyMessage = quickJourney.message;
  const selectedDeliverables = GENERATOR_SLOTS.filter(slot => selectedAgents[slot.key]).map(slot => slot.title);
  const advancedJourneyMessage = selectedDeliverables.length
    ? `Selected: ${selectedDeliverables.join(', ')}. Review your brief before generating. Vocal takes save to your project automatically.`
    : 'Choose the generators you want to use below.';
  const needsSongVoice = outputFormat === 'music' && voiceSource === 'personal' && !personalVoiceStatus.available;
  const quickSongNeedsVoice = needsSongVoice && quickOutcome !== 'song-draft';
  const quickCreateDisabled = isGenerating || (editingVoiceSample && quickOutcome !== 'song-draft')
    || (!quickSongNeedsVoice && !songIdea.trim());
  const activeSampleName = singingLibrary.references.find(reference => reference.id === personalReferenceId)?.name;
  const hasVocalLyrics = Boolean((personalLyricsExcerpt || outputs.lyrics)?.trim());
  const vocalOnlyAction = Boolean((existingProject?.id || newProductionProjectIdRef.current)
    && (voiceSource === 'personal' && !shortVoiceSong ? mediaUrls.audio : outputs.lyrics?.trim()));
  const voiceAction = auth.currentUser && !songVocalUrl ? {
    label: vocalOnlyAction ? 'Create vocal take' : songIdea.trim() ? 'Create song with vocals' : 'Add a song idea',
    busy: isGenerating || generatingMedia.vocals || isSavingProject,
    unavailable: voiceSource === 'personal' && needsSongVoice,
    run: () => {
      if (vocalOnlyAction) void handleGenerateVocals();
      else if (!songIdea.trim()) document.getElementById('studio-song-brief')?.focus();
      else startQuickCreate('song');
    },
  } : null;

  const openSongVoiceSettings = () => {
    const heading = document.getElementById('song-voice-heading');
    heading?.focus({ preventScroll: true });
    heading?.scrollIntoView({ block: 'nearest' });
  };

  const openAdvancedVocalSettings = () => {
    expandSection('vocalEngine');
    const button = document.getElementById('advanced-vocal-settings');
    button?.focus({ preventScroll: true });
    button?.scrollIntoView({ block: 'nearest' });
  };

  const handleJourneyAction = () => {
    if (!songIdea) {
      document.getElementById('studio-song-brief')?.focus();
      return;
    }
    if (needsSongVoice && quickOutcome !== 'song-draft') {
      openSongVoiceSettings();
      return;
    }
    if (!outputs.lyrics && !mediaUrls.audio) {
      startQuickCreate();
      return;
    }
    viewResults();
  };

  function viewResults() {
    const results = document.getElementById('orchestrator-results-grid');
    if (!results) return;
    results.focus({ preventScroll: true });
    results.scrollIntoView({ block: 'start', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  }

  const currentSongSession = songSessionState({ videoSoundtrackUrl: videoSoundtrackRef.current, voiceSource, voiceStyle, genre, rapStyle, voiceSampleUrl,
    personalReferenceId, personalLyricsExcerpt, referenceSongUrl, references: songReferences, mixPreset, mixVocalVolume, mixBeatVolume,
    outputFormat, selectedOutputPreset, songStructure, arrangementSections, expandedSections, renderedMixSignature, performance: activePerformance });
  currentSongSessionRef.current = currentSongSession;
  const songSignature = songStateSignature({ session: currentSongSession, outputs, mediaUrls, songIdea,
    language, style, model, duration, bars, useBars, projectBpm, structure, mood, selectedAgents, quickMode, quickOutcome, quickGenre });
  currentSongSignatureRef.current = songSignature;
  useEffect(() => {
    if (!restoringSongRef.current && savedSongSignatureRef.current && savedSongSignatureRef.current !== songSignature && isSaved) setIsSaved(false);
  }, [songSignature, isSaved]);

  useEffect(() => {
    if (!isOpen || !vocalEntry?.revisionKind) return;
    (document.getElementById(vocalEntry.revisionKind === 'video' ? 'studio-video-revision' : 'song-voice-heading'))?.scrollIntoView({ block: 'start' });
  }, [isOpen, vocalEntry?.revisionKind]);

  if (!isOpen) return null;

  return (
    <div 
      className="studio-orchestrator-overlay animate-fadeIn"
      style={{
        position: 'fixed',
        top: 0,
        left: 0,
        right: 0,
        height: '100dvh',
        background: 'var(--studio-bg, #f3efe5)',
        color: 'var(--studio-ink, #202724)',
        zIndex: 10000,
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden'
      }}
    >
      {/* Header */}
      <div style={{ 
        padding: isMobile ? 'max(12px, env(safe-area-inset-top, 0px)) 16px 12px' : '16px 24px',
        flexShrink: 0,
        display: 'flex', 
        justifyContent: 'space-between', 
        alignItems: 'center',
        borderBottom: "1px solid var(--studio-border, #d8d5c9)",
        background: "var(--studio-surface-alt, #e4e8dc)",
        backdropFilter: 'blur(10px)',
        position: 'sticky',
        top: 0,
        zIndex: 10
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <div style={{
            width: isMobile ? '40px' : '48px',
            height: isMobile ? '40px' : '48px',
            borderRadius: '14px',
            background: "linear-gradient(135deg, var(--studio-surface, #fbf8f1), var(--studio-accent-soft, #f0ded2))",
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            boxShadow: "none"
          }}>
            <Zap size={isMobile ? 22 : 26} color="var(--studio-ink, #202724)" />
          </div>
          <div>
            <h2 style={{ margin: 0, fontSize: isMobile ? '1.1rem' : '1.4rem', fontWeight: '700' }}>Studio Orchestrator <span style={{ color: "var(--studio-accent, #a34229)", fontSize: '0.6em', border: "1px solid var(--studio-accent, #a34229)", padding: '1px 4px', borderRadius: '4px', marginLeft: '6px' }}>V3.5</span></h2>
            <p style={{ margin: 0, fontSize: isMobile ? '0.7rem' : '0.8rem', color: "var(--studio-muted, #646c64)", display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
              {existingProject ? (
                <>
                  <span style={{ 
                    color: "var(--studio-sage, #566954)",
                    fontWeight: '600',
                    maxWidth: isMobile ? '120px' : '200px',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    display: 'inline-block'
                  }}>
                    {existingProject?.name || 'Current Project'}
                  </span>
                </>
              ) : (
                <>4 AI Generators • One Unified Pipeline</>
              )}
              {/* Always reachable: lets the user load a saved project or start
                  fresh from any state, not only after a project is loaded. */}
              {onSwitchProject && (
                <button
                  onClick={(e) => { e.stopPropagation(); if (!vocalCreationInFlightRef.current) setShowProjectSwitcher(true); }}
                  disabled={generatingMedia.vocals || isSavingProject}
                  aria-label="Switch project"
                  style={{
                    background: "var(--studio-surface-alt, #e4e8dc)",
                    border: "1px solid var(--studio-border, #d8d5c9)",
                    borderRadius: '6px',
                    padding: '1px 6px',
                    color: "var(--studio-sage, #566954)",
                    fontSize: '0.65rem',
                    fontWeight: '600',
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '3px'
                  }}
                >
                  <RefreshCw size={10} /> {existingProject ? 'Switch' : 'Open project'}
                </button>
              )}
            </p>
          </div>
        </div>
        <button 
          onClick={handleCloseWithCheck}
          aria-label="Close orchestrator"
          style={{ 
            background: "var(--studio-surface, #fbf8f1)",
            border: 'none', 
            borderRadius: '12px',
            width: isMobile ? '38px' : '44px',
            height: isMobile ? '38px' : '44px',
            flexShrink: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer',
            transition: 'all 0.2s'
          }}
        >
          <X size={20} color="var(--studio-ink, #202724)" />
        </button>
      </div>

      {/* Main Content - Scrollable area */}
      <div 
        className="orchestrator-scroll-container"
        style={{ 
          flex: 1, 
          padding: isMobile ? '8px 8px' : '12px 16px',
          maxWidth: '1200px',
          margin: '0 auto',
          width: '100%',
          overflowY: 'auto',
          overflowX: 'hidden',
          WebkitOverflowScrolling: 'touch'
        }}
      >
        {(!quickMode || outputFormat !== 'music' || outputs.lyrics || mediaUrls.audio) && <section
          aria-label="Creation progress"
          style={{
            marginBottom: '10px',
            border: "1px solid var(--studio-border, #d8d5c9)",
            borderRadius: '16px',
            padding: isMobile ? '12px' : '14px 16px',
            background: "linear-gradient(135deg, var(--studio-surface, #fbf8f1), var(--studio-accent-soft, #f0ded2))"
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: isMobile ? 'flex-start' : 'center', gap: '12px', flexDirection: isMobile ? 'column' : 'row' }}>
            <div>
              <div style={{ color: "var(--studio-sage, #566954)", fontSize: '0.72rem', fontWeight: 800, letterSpacing: '0.08em', textTransform: 'uppercase' }}>Your next creative step</div>
              <p style={{ margin: '4px 0 0', color: "var(--studio-ink, #202724)", fontSize: isMobile ? '0.82rem' : '0.9rem', lineHeight: 1.45 }}>{quickMode ? journeyMessage : advancedJourneyMessage}</p>
            </div>
            <button
              type="button"
              disabled={isGenerating || isSavingProject}
              onClick={quickMode ? handleJourneyAction : () => document.getElementById('studio-song-brief')?.focus()}
              style={{
                border: "1px solid var(--studio-border, #d8d5c9)",
                borderRadius: '10px', background: "var(--studio-surface-alt, #e4e8dc)", color: "var(--studio-sage, #566954)",
                cursor: 'pointer', fontWeight: 700, fontSize: '0.78rem', minHeight: '40px', padding: '8px 12px', whiteSpace: 'nowrap'
              }}
            >
              {!quickMode ? 'Review brief' : nextJourneyStage === 'brief' ? 'Write brief'
                : needsSongVoice && quickOutcome !== 'song-draft' ? 'Review song voice'
                : outputs.lyrics || mediaUrls.audio ? 'Review takes' : 'Create song'}
            </button>
          </div>
          <div style={{ display: 'flex', gap: '6px', marginTop: '12px', overflowX: 'auto', paddingBottom: '2px' }}>
            {journeyStages.map((stage) => (
              <div key={stage.id} style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', color: stage.complete ? "var(--studio-sage, #566954)" : stage.id === nextJourneyStage ? "var(--studio-sage, #566954)" : "var(--studio-muted, #646c64)", fontSize: '0.7rem', fontWeight: stage.id === nextJourneyStage ? 700 : 600, whiteSpace: 'nowrap' }}>
                <span style={{ width: '7px', height: '7px', borderRadius: '50%', background: stage.complete ? "var(--studio-surface-alt, #e4e8dc)" : stage.id === nextJourneyStage ? "var(--studio-surface-alt, #e4e8dc)" : "var(--studio-surface, #fbf8f1)" }} />
                {stage.label}
              </div>
            ))}
          </div>
        </section>}
        
        <div className="studio-production-modes" role="group" aria-label="Production mode">
            <button type="button" aria-pressed={quickMode} onClick={() => setQuickMode(true)}>Basic</button>
            <button type="button" aria-pressed={!quickMode} onClick={() => setQuickMode(false)}>Advanced</button>
        </div>

          {outputFormat === 'music' && <SongReferencesPanel key={auth.currentUser?.uid || 'guest'} backendUrl={BACKEND_URL} getHeaders={getHeaders}
            currentUid={() => auth.currentUser?.uid} accountId={auth.currentUser?.uid}
            genres={ALL_GENRES} projectGenre={quickMode ? quickGenre : style}
            onOpenAdvancedVocals={quickMode ? undefined : openAdvancedVocalSettings}
            onContinueToSong={() => document.getElementById('studio-song-brief')?.focus()}
            generationBusy={isGenerating || generatingMedia.vocals || isSavingProject}
            onVoiceEditingChange={setEditingVoiceSample}
            references={songReferences.length ? songReferences : referenceSongUrl ? [{ url: referenceSongUrl, name: 'Saved song reference' }] : []}
            onReferencesChange={items => { setSongReferences(items); setReferenceSongUrl(items[0]?.url || null); }}
            voiceSource={voiceSource} onVoiceSourceChange={source => { setVoiceSource(source); setVoiceStyle(source === 'personal' ? 'cloned' : 'singer'); }}
            voiceStyle={voiceStyle} onVoiceStyleChange={setVoiceStyle}
            voiceAction={quickMode ? undefined : voiceAction}
            generatedVocalSrc={quickMode ? vocalPlaybackSrc : null}
            personalReferenceId={personalReferenceId} onPersonalReferenceChange={reference => { setPersonalReferenceId(reference?.id || null); setVoiceSampleUrl(reference?.url || null); }}
            alternateSong={songVocalUrl && outputs.lyrics && vocalEntry?.revisionKind !== 'video' ? {
              kind: vocalEntry?.revisionKind,
              busy: isGenerating || generatingMedia.vocals || isSavingProject,
              canGenerate: voiceSource !== 'personal' || (shortVoiceSong && personalVoiceStatus.available),
              unsavedTake: unsavedAlternateVocal,
              latestPreview: latestRevisionPreview?.projectId === activeVocalProjectRef.current ? latestRevisionPreview.url : null, currentMaster: mediaUrls.mixedAudio,
              create: reviseSongTake,
              retrySave: () => saveAlternateVocal(unsavedAlternateVocal),
            } : null}
            onLibraryChange={setSingingLibrary} />}

        {vocalEntry?.revisionKind === 'video' && <section className="studio-arrangement-card" aria-labelledby="studio-video-revision">
          <h2 id="studio-video-revision">Create a video for the current master</h2>
          <p>Studio uses the saved song as the soundtrack. The audio and cover stay saved. Synced video costs 20 Studio credits.</p>
          <button type="button" className="btn-pill primary" disabled={generatingMedia.video || !mediaUrls.mixedAudio}
            onClick={async () => {
              const result = await handleGenerateVideo(null, { packageAudio: mediaUrlsRef.current.mixedAudio });
              if (result?.ok) await handleCreateProjectRef.current?.({ automatic: true });
              else if (result?.error) toast.error(result.error, { id: 'gen-video' });
            }}>{generatingMedia.video ? 'Creating video…' : 'Create synced video'}</button>
        </section>}

        <section className="studio-arrangement-card" aria-labelledby="studio-arrangement-heading">
          <header>
            <h2 id="studio-arrangement-heading">{outputFormat === 'music' ? 'Create your song' : 'Set up your project'}</h2>
            <p>{outputFormat === 'music' ? 'Describe the song, choose the genre and outputs, then start generation.' : 'Enter your brief and choose the outputs you want to create.'}</p>
          </header>
          {outputFormat === 'music' && (!quickMode || quickOutcome !== 'song-draft') && (
            <div className="studio-song-voice-summary">
              <div><strong>{voiceSource === 'studio' ? 'Studio performer' : activeSampleName || 'My Voice'}</strong>
                <span>{voiceSource === 'studio' ? 'Full-song vocal'
                  : needsSongVoice ? 'Choose a saved sample or add one'
                  : shortVoiceSong ? 'Full song in your voice' : 'Short vocal take'}</span>
              </div>
              <button type="button" onClick={openSongVoiceSettings} disabled={isGenerating || generatingMedia.vocals}>Review voice</button>
            </div>
          )}
          {outputFormat === 'music' && <details className="studio-own-lyrics">
            <summary>{personalLyricsExcerpt.trim() ? 'Using your lyrics' : 'Use my own lyrics (optional)'}</summary>
            <label>Your lyrics
              <textarea value={personalLyricsExcerpt} onChange={event => setPersonalLyricsExcerpt(event.target.value)} rows={4}
                aria-describedby="studio-own-lyrics-hint" disabled={isGenerating} />
            </label>
            <p id="studio-own-lyrics-hint">Leave blank for Studio to write the lyrics from your brief. {voiceSource === 'personal' && !shortVoiceSong && 'Short vocal takes support up to 400 characters.'}</p>
          </details>}
          {quickMode ? (
            /* ═══════ QUICK CREATE MODE ═══════ */
            <div className="quick-song-form">
              <input
                id="studio-song-brief"
                aria-label="Describe your song"
                value={songIdea}
                onChange={(e) => setSongIdea(e.target.value)}
                placeholder="Describe your song in one line..."
                style={{
                  flex: 1,
                  padding: '14px 20px',
                  borderRadius: '12px',
                  background: "var(--studio-surface-alt, #e4e8dc)",
                  border: "1px solid var(--studio-border, #d8d5c9)",
                  color: "var(--studio-ink, #202724)",
                  fontSize: isMobile ? '0.9rem' : '1rem',
                  outline: 'none',
                  minHeight: '52px',
                  fontFamily: 'inherit'
                }}
              />
              <select
                aria-label="Song genre"
                value={quickGenre}
                onChange={(e) => {
                  setQuickGenre(e.target.value);
                  applyGenrePreset(e.target.value);
                }}
                style={{
                  padding: '14px 16px',
                  borderRadius: '12px',
                  background: "var(--studio-surface-alt, #e4e8dc)",
                  border: "1px solid var(--studio-border, #d8d5c9)",
                  color: "var(--studio-sage, #566954)",
                  fontSize: '0.85rem',
                  fontWeight: '600',
                  cursor: 'pointer',
                  outline: 'none',
                  minHeight: '52px',
                  minWidth: isMobile ? 'auto' : '160px',
                  WebkitAppearance: 'none',
                  appearance: 'none',
                  backgroundImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12'%3E%3Cpath fill='%238b5cf6' d='M6 8L1 3h10z'/%3E%3C/svg%3E")`,
                  backgroundRepeat: 'no-repeat',
                  backgroundPosition: 'right 12px center'
                }}
              >
                {ALL_GENRES.map(g => (
                  <option key={g} value={g} style={{ background: "var(--studio-surface, #fbf8f1)" }}>{g}</option>
                ))}
              </select>
              <select
                value={quickOutcome}
                onChange={(e) => setQuickOutcome(e.target.value)}
                aria-label="Choose what to create"
                style={{
                  padding: '14px 16px', borderRadius: '12px', background: "var(--studio-surface-alt, #e4e8dc)",
                  border: "1px solid var(--studio-border, #d8d5c9)", color: "var(--studio-sage, #566954)", fontSize: '0.85rem',
                  fontWeight: '600', cursor: 'pointer', outline: 'none', minHeight: '52px',
                  minWidth: isMobile ? 'auto' : '150px'
                }}
              >
                <option value="song" style={{ background: "var(--studio-surface, #fbf8f1)" }}>Song — vocals + beat</option>
                <option value="song-draft" style={{ background: "var(--studio-surface, #fbf8f1)" }}>Lyrics + beat only</option>
                <option value="full-package" style={{ background: "var(--studio-surface, #fbf8f1)" }}>Full package · song, cover & video</option>
              </select>
              <button
                className="quick-create-submit studio-primary-action"
                onClick={() => {
                  if (quickSongNeedsVoice) openSongVoiceSettings();
                  else startQuickCreate();
                }}
                disabled={quickCreateDisabled}
                style={{
                  padding: '14px 28px',
                  borderRadius: '12px',
                  background: isGenerating ? (vocalQuality === 'premium' ? "var(--studio-accent-soft, #f0ded2)" : "var(--studio-surface-alt, #e4e8dc)") : (vocalQuality === 'premium' ? "linear-gradient(135deg, var(--studio-surface, #fbf8f1), var(--studio-accent-soft, #f0ded2))" : "linear-gradient(135deg, var(--studio-surface, #fbf8f1), var(--studio-accent-soft, #f0ded2))"),
                  border: 'none',
                  color: vocalQuality === 'premium' ? "var(--studio-ink, #202724)" : "var(--studio-ink, #202724)",
                  fontWeight: '800',
                  fontSize: '1rem',
                  cursor: quickCreateDisabled ? 'not-allowed' : 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '8px',
                  opacity: quickCreateDisabled ? 0.5 : 1,
                  boxShadow: isGenerating ? 'none' : "none",
                  minHeight: '52px',
                  whiteSpace: 'nowrap',
                  minWidth: isMobile ? 'auto' : '160px'
                }}
              >
                {isGenerating ? (
                  <>
                    <Loader2 size={18} className="spin" />
                    Creating...
                  </>
                ) : (
                  <>
                    <Sparkles size={18} />
                    <span>{editingVoiceSample && quickOutcome !== 'song-draft' ? 'Finish voice setup first'
                      : quickSongNeedsVoice ? 'Set up my voice'
                      : quickOutcome === 'song-draft' ? 'Create Draft'
                      : shortVoiceSong ? (quickOutcome === 'full-package' ? 'Create package in my voice' : 'Create song in my voice')
                      : voiceSource === 'personal' ? (quickOutcome === 'full-package' ? 'Create package with short vocal' : 'Create song with short vocal')
                      : quickOutcome === 'full-package' ? (creatorMode === 'creator' ? 'Create Full Project' : 'Create Full Package') : 'Create Song'}</span>
                  </>
                )}
              </button>
              <p className="quick-song-explanation">
                {quickOutcome === 'full-package' && 'Creates lyrics, vocals, a beat, cover art, and a music video. The selected steps use Studio credits. '}
                Lyrics: {quickBriefSettings.language || language}{quickBriefSettings.language ? ' (from your brief)' : ''}.{' '}
                {quickOutcome !== 'song-draft' && voiceSource !== 'personal' && <>Target: approximately {quickBriefSettings.duration || GENRE_PRESETS[quickGenre]?.duration || duration} seconds; performance length may vary.{' '}</>}
                {LATIN_SONG_GENRES.find(({ label }) => label === quickGenre)?.hint && <>
                  {LATIN_SONG_GENRES.find(({ label }) => label === quickGenre).hint} Tempo and lyric language are adjustable in Advanced.{' '}
                </>}
                {quickOutcome !== 'song-draft' && 'Studio writes the lyrics from your brief unless you supply your own.'}
              </p>
            </div>
          ) : (
            /* ═══════ ADVANCED MODE ═══════ */
            <>
          {/* Content Idea Input - Stacks on mobile */}
          <div style={{
            display: 'flex',
            flexDirection: 'column',
            gap: isMobile ? '8px' : '12px',
            marginBottom: isMobile ? '12px' : '16px'
          }}>
            <textarea
              id="studio-song-brief"
              value={songIdea}
              onChange={(e) => setSongIdea(e.target.value)}
              placeholder={creatorMode === 'creator' ? "Describe your content idea, topic, or concept..." : "Describe your song idea, vibe, or concept..."}
              rows={isMobile ? 3 : 2}
              style={{
                width: '100%',
                padding: isMobile ? '10px 12px' : '16px 20px',
                borderRadius: '12px',
                background: "var(--studio-surface-alt, #e4e8dc)",
                border: "1px solid var(--studio-border, #d8d5c9)",
                color: "var(--studio-ink, #202724)",
                fontSize: isMobile ? '0.9rem' : '1rem',
                outline: 'none',
                minHeight: isMobile ? '100px' : '56px',
                resize: 'none',
                fontFamily: 'inherit',
                lineHeight: '1.5'
              }}
            />

            {/* Song Structure Selector */}
            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
              {[
                { id: 'single', label: 'Single', desc: '1V + Chorus' },
                { id: 'full', label: 'Full Track', desc: '2V + Chorus + Bridge' },
                { id: 'extended', label: 'Extended', desc: '3V + 2C + Bridge + Outro' }
              ].map(opt => (
                <button
                  key={opt.id}
                  onClick={() => setSongStructure(opt.id)}
                  style={{
                    padding: '6px 12px',
                    borderRadius: '8px',
                    background: songStructure === opt.id ? "var(--studio-surface-alt, #e4e8dc)" : "var(--studio-surface, #fbf8f1)",
                    border: `1px solid ${songStructure === opt.id ? "var(--studio-border, #d8d5c9)" : "var(--studio-border, #d8d5c9)"}`,
                    color: songStructure === opt.id ? "var(--studio-sage, #566954)" : "var(--studio-muted, #646c64)",
                    fontSize: '0.75rem',
                    fontWeight: songStructure === opt.id ? '600' : '400',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px'
                  }}
                >
                  {opt.label}
                  <span style={{ fontSize: '0.65rem', opacity: 0.6 }}>{opt.desc}</span>
                </button>
              ))}
            </div>

            {/* Action Buttons Row */}
            <div style={{ display: 'flex', gap: '10px' }}>
              {/* STT Button */}
              <button
                onClick={isListening ? stopListening : startListening}
                style={{
                  padding: '14px 16px',
                  borderRadius: '12px',
                  background: isListening ? "var(--studio-accent-soft, #f0ded2)" : "var(--studio-surface, #fbf8f1)",
                  border: `1px solid ${isListening ? "var(--studio-border, #d8d5c9)" : "var(--studio-border, #d8d5c9)"}`,
                  color: isListening ? "var(--studio-danger, #9a4033)" : "var(--studio-ink, #202724)",
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  minWidth: '52px',
                  minHeight: '52px'
                }}
                title={isListening ? "Stop Listening" : "Voice Input"}
              >
                {isListening ? <MicOff size={22} /> : <Mic size={22} />}
              </button>
              
              <button
                onClick={handleGenerate}
                className="studio-primary-action"
                disabled={isGenerating || !songIdea.trim() || Object.values(selectedAgents).filter(Boolean).length === 0}
                style={{
                  flex: 1,
                  padding: '14px 24px',
                  borderRadius: '12px',
                  background: isGenerating ? (vocalQuality === 'premium' ? "var(--studio-accent-soft, #f0ded2)" : "var(--studio-surface-alt, #e4e8dc)") : (vocalQuality === 'premium' ? "linear-gradient(135deg, var(--studio-surface, #fbf8f1), var(--studio-accent-soft, #f0ded2))" : "linear-gradient(135deg, var(--studio-surface, #fbf8f1), var(--studio-accent-soft, #f0ded2))"),
                  border: 'none',
                  color: vocalQuality === 'premium' ? "var(--studio-ink, #202724)" : "var(--studio-ink, #202724)",
                  fontWeight: '800',
                  fontSize: '1rem',
                  cursor: isGenerating || !songIdea.trim() || Object.values(selectedAgents).filter(Boolean).length === 0 ? 'not-allowed' : 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '10px',
                  opacity: !songIdea.trim() || Object.values(selectedAgents).filter(Boolean).length === 0 ? 0.5 : 1,
                  boxShadow: isGenerating ? 'none' : "none",
                  minHeight: '52px'
                }}
              >
                {isGenerating ? (
                  <>
                    <Loader2 size={20} className="spin" />
                    Generating...
                  </>
                ) : (
                  <>
                    <Sparkles size={20} />
                    Generate {Object.values(selectedAgents).filter(Boolean).length === 4 
                      ? 'All' 
                      : `${Object.values(selectedAgents).filter(Boolean).length} Output${Object.values(selectedAgents).filter(Boolean).length !== 1 ? 's' : ''}`}
                    <span style={{ fontSize: '0.65rem', opacity: 0.7, fontWeight: '400', marginLeft: '4px' }}>
                      (~{(() => {
                        let cost = 0;
                        const active = selectedAgents;
                        if (active.lyrics) cost += 1 + 2; // text + vocals
                        if (active.audio) cost += 1 + 10; // text + beat audio (flat, full-length)
                        if (active.visual) cost += 1 + 3; // text + image
                        if (active.video) cost += 1 + 15; // text + video
                        if (active.lyrics && active.audio) cost += 10; // final mix
                        return cost;
                      })()}cr)
                    </span>
                  </>
                )}
              </button>
            </div>
          </div>
          
          {/* Quick Examples - scrollable on mobile */}
          <div style={{ 
            display: 'flex', 
            gap: '8px', 
            flexWrap: 'wrap', 
            alignItems: 'center',
            paddingBottom: '4px'
          }}>
            <button
              onClick={() => setShowSuggestions(!showSuggestions)}
              style={{
                padding: '8px 14px',
                borderRadius: '10px',
                background: showSuggestions ? "var(--studio-surface-alt, #e4e8dc)" : "var(--studio-surface, #fbf8f1)",
                border: "1px solid var(--studio-border, #d8d5c9)",
                color: showSuggestions ? "var(--studio-accent, #a34229)" : "var(--studio-muted, #646c64)",
                fontSize: '0.8rem',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                minHeight: '40px',
                whiteSpace: 'nowrap'
              }}
            >
              <Lightbulb size={14} />
              {showSuggestions ? 'Hide Ideas' : 'Need Ideas?'}
            </button>
            {showSuggestions && EXAMPLE_IDEAS.map((idea, i) => (
              <button
                key={i}
                onClick={() => { setSongIdea(idea); setShowSuggestions(false); }}
                style={{
                  padding: '10px 16px',
                  borderRadius: '20px',
                  background: "var(--studio-surface-alt, #e4e8dc)",
                  border: "1px solid var(--studio-border, #d8d5c9)",
                  color: "var(--studio-ink, #202724)",
                  fontSize: '0.85rem',
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                  minHeight: '40px'
                }}
              >
                {idea}
              </button>
            ))}
          </div>
            </>
          )}
        </section>

        {/* Activity Status Panel — shows during ANY individual generation */}
        {(() => {
          const mediaLabels = { audio: 'Beat Audio', vocals: 'Vocals', image: 'Artwork', video: 'Video' };
          const mediaColors = { audio: '#22d3ee', vocals: '#a78bfa', image: '#fb923c', video: '#f87171' };
          const activeItems = Object.entries(generatingMedia).filter(([, v]) => v);
          const slotItems = Object.entries(generatingSlots).filter(([, v]) => v);
          // Combine: generatingMedia tracks media synthesis, generatingSlots tracks text generation
          const allActive = [
            ...activeItems.map(([k]) => ({ key: k, label: `Creating ${mediaLabels[k] || k}...`, color: (k === 'vocals' && vocalQuality === 'premium') ? "#806023" : (mediaColors[k] || "#566954") })),
            ...slotItems.filter(([k]) => !activeItems.some(([mk]) => mk === k)).map(([k]) => ({ key: `slot-${k}`, label: `Generating ${k} concept...`, color: (k === 'lyrics' && vocalQuality === 'premium') ? "#806023" : "#566954" }))
          ];
          if (allActive.length === 0 || (isGenerating && pipelineSteps.length > 0)) return null;
          return (
            <div style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: '8px',
              marginBottom: '16px',
              padding: '12px 16px',
              background: "var(--studio-surface-alt, #e4e8dc)",
              borderRadius: '12px',
              border: "1px solid var(--studio-border, #d8d5c9)",
              alignItems: 'center'
            }}>
              <Loader2 size={14} className="spin" style={{ color: "var(--studio-sage, #566954)", flexShrink: 0 }} />
              {allActive.map(item => (
                <span key={item.key} style={{
                  fontSize: '0.8rem',
                  fontWeight: '600',
                  color: 'var(--studio-sage, #566954)',
                  background: `${item.color}15`,
                  padding: '4px 10px',
                  borderRadius: '6px',
                  border: `1px solid ${item.color}30`
                }}>
                  {item.label}
                </span>
              ))}
            </div>
          );
        })()}

        {(isRecoveringProduction || recoveryOfferVisible(recoveredProductionJob, existingProject?.id, songIdea,
          productionRunStartedRef.current && recoveredProductionJob?.id !== productionJobIdRef.current)) && !isGenerating && (
          <div style={{
            background: "linear-gradient(135deg, var(--studio-surface, #fbf8f1), var(--studio-accent-soft, #f0ded2))",
            borderRadius: '14px',
            padding: isMobile ? '14px' : '16px 18px',
            marginBottom: '16px',
            border: "1px solid var(--studio-border, #d8d5c9)",
            display: 'flex',
            flexDirection: isMobile ? 'column' : 'row',
            gap: '14px',
            alignItems: isMobile ? 'stretch' : 'center'
          }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: "var(--studio-ink, #202724)", fontWeight: 700 }}>
                <RefreshCw size={16} className={isRecoveringProduction ? 'spin' : ''} />
                {isRecoveringProduction ? 'Checking your production desk…' : 'Production ready to resume'}
              </div>
              {recoveredProductionJob && (
                <div style={{ marginTop: '5px', color: "var(--studio-muted, #646c64)", fontSize: '0.8rem', lineHeight: 1.45 }}>
                  {recoveredProductionJob.lastError === TEXT_PROVIDER_PAUSE && <div>{TEXT_PROVIDER_PAUSE}</div>}
                  <div>“{recoveredProductionJob.prompt}” · {recoverySummary.completed} complete · {recoverySummary.failures.length} need attention · {recoverySummary.waiting} waiting</div>
                  {recoverySummary.failures.length > 0 && (
                    <details>
                      <summary>Review stage errors</summary>
                      <ul>
                        {recoverySummary.failures.map(step => (
                          <li key={step.id}>{step.label} — {step.errorMessage || 'This stage did not finish.'}</li>
                        ))}
                      </ul>
                    </details>
                  )}
                  {recoveredProductionJob.snapshot?.videoJobId && <div>Studio will check the existing video render first.</div>}
                  {recoveredProductionJob.settings?.includeVocals !== false && !recoveredProductionJob.settings?.voiceSource
                    && !recoveredProductionJob.snapshot?.mediaUrls?.vocals && !recoveredProductionJob.snapshot?.mediaUrls?.lyricsVocal
                    && <div>This older package has no saved voice selection. Review the voice selected above before resuming.</div>}
                </div>
              )}
            </div>
            {recoveredProductionJob && (
              <div style={{ display: 'flex', gap: '8px', flexShrink: 0 }}>
                <button
                  onClick={resumeRecoveredProduction}
                  disabled={editingVoiceSample && recoveredProductionJob.settings?.includeVocals !== false}
                  style={{
                    border: 0,
                    borderRadius: '9px',
                    padding: '9px 14px',
                    background: "var(--studio-surface-alt, #e4e8dc)",
                    color: "var(--studio-ink, #202724)",
                    fontWeight: 700,
                    cursor: 'pointer'
                  }}
                >
                  {recoveredProductionJob.settings?.includeVocals !== false && !recoveredProductionJob.settings?.voiceSource
                    && !recoveredProductionJob.snapshot?.mediaUrls?.vocals && !recoveredProductionJob.snapshot?.mediaUrls?.lyricsVocal
                    ? `Resume with ${voiceSource === 'personal' ? 'My Voice' : 'Studio performer'}` : 'Resume production'}
                </button>
                <button
                  onClick={discardRecoveredProduction}
                  aria-label="Discard recovered production"
                  title="Discard this unfinished run so it stops appearing"
                  style={{
                    borderRadius: '9px',
                    padding: '9px 11px',
                    background: "var(--studio-surface, #fbf8f1)",
                    border: "1px solid var(--studio-border, #d8d5c9)",
                    color: "var(--studio-muted, #646c64)",
                    cursor: 'pointer'
                  }}
                >
                  Discard
                </button>
              </div>
            )}
          </div>
        )}

        {/* Pipeline Progress Feed */}
        {pipelineSteps.length > 0 && (isGenerating || pipelineSteps.some(step => step.status === 'error')) && (
          <div id="production-pipeline-progress" style={{
            background: "var(--studio-surface, #fbf8f1)",
            borderRadius: '12px',
            padding: isMobile ? '12px' : '16px',
            marginBottom: '16px',
            border: "1px solid var(--studio-border, #d8d5c9)"
          }}>
            <div style={{
              fontSize: '0.75rem',
              fontWeight: '600',
              color: "var(--studio-muted, #646c64)",
              textTransform: 'uppercase',
              letterSpacing: '0.05em',
              marginBottom: '12px',
              display: 'flex',
              alignItems: 'center',
              gap: '8px'
            }}>
              {isGenerating
                ? <Loader2 size={14} className="spin" style={{ color: "var(--studio-sage, #566954)" }} />
                : <X size={14} style={{ color: "var(--studio-danger, #9a4033)" }} />}
              {isGenerating ? 'Pipeline Progress' : textProviderPaused ? 'Production paused' : 'Pipeline needs attention'}
            </div>
            {textProviderPaused && !isGenerating && (
              <div role="status" style={{ marginBottom: 12, fontSize: '0.85rem', lineHeight: 1.5 }}>
                <p>{TEXT_PROVIDER_PAUSE}</p>
                <p>Completed stages are kept. Any remaining stages are waiting.</p>
              </div>
            )}
            {pipelineSteps.map((step) => (
              <div key={step.id} style={{
                display: 'flex',
                alignItems: 'center',
                gap: '10px',
                padding: '6px 0',
                opacity: step.status === 'pending' ? 0.4 : 1,
                transition: 'opacity 0.3s',
                color: (vocalQuality === 'premium' && (step.id === 'vocals' || step.id === 'lyrics')) ? "var(--studio-warning, #806023)" : 'inherit'
              }}>
                {step.status === 'done' ? (
                  <CheckCircle2 size={16} style={{ color: "var(--studio-sage, #566954)", flexShrink: 0 }} />
                ) : step.status === 'active' ? (
                  <Loader2 size={16} className="spin" style={{ color: vocalQuality === 'premium' ? "var(--studio-warning, #806023)" : "var(--studio-sage, #566954)", flexShrink: 0 }} />
                ) : step.status === 'error' ? (
                  <X size={16} style={{ color: "var(--studio-danger, #9a4033)", flexShrink: 0 }} />
                ) : (
                  <div style={{ width: 16, height: 16, borderRadius: '50%', border: "2px solid var(--studio-border, #d8d5c9)", flexShrink: 0 }} />
                )}
                <div style={{
                  fontSize: '0.8rem',
                  color: step.status === 'active' ? "var(--studio-sage, #566954)" : step.status === 'done' ? "var(--studio-sage, #566954)" : step.status === 'error' ? "var(--studio-danger, #9a4033)" : "var(--studio-muted, #646c64)",
                  fontWeight: step.status === 'active' ? '600' : '400',
                  flex: 1
                }}>
                  <div>{step.label}</div>
                  {step.status === 'error' && step.errorMessage && step.errorMessage !== TEXT_PROVIDER_PAUSE && (
                    <div style={{ marginTop: '3px', fontSize: '0.7rem', lineHeight: 1.35, color: "var(--studio-accent, #a34229)" }}>
                      {step.errorMessage}
                    </div>
                  )}
                </div>
                {step.status === 'done' && step.startTime && step.endTime && (
                  <span style={{ fontSize: '0.7rem', color: "var(--studio-muted, #646c64)" }}>
                    {((step.endTime - step.startTime) / 1000).toFixed(1)}s
                  </span>
                )}
                {!recoveredProductionJob && step.status === 'error' && step.errorMessage !== TEXT_PROVIDER_PAUSE && ['beat-audio', 'vocals', 'image', 'video', 'mux', 'final'].includes(step.id)
                  && (step.id !== 'vocals' || ((mediaUrls.vocals || mediaUrls.lyricsVocal)
                    ? mediaDurabilityRef.current.vocals !== false : Boolean(outputs.lyrics?.trim()))) && (
                  <button
                    disabled={Boolean(retryingStep) || isGenerating}
                    onClick={async () => {
                      if (retryStepLock.current || isGenerating) return;
                      retryStepLock.current = true;
                      setRetryingStep(step.id);
                      updatePipelineStep(step.id, 'active');
                      try {
                        const headers = await getHeaders();
                        let retrySucceeded = false;
                        if (step.id === 'beat-audio') {
                          retrySucceeded = await handleGenerateAudio(outputs.audio);
                        } else if (step.id === 'vocals') {
                          if (mediaUrlsRef.current.vocals || mediaUrlsRef.current.lyricsVocal) {
                            retrySucceeded = mediaDurabilityRef.current.vocals !== false && await handleCreateProject({ automatic: true });
                          } else if (outputsRef.current.lyrics?.trim()) {
                            retrySucceeded = await handleGenerateVocals(outputsRef.current.lyrics);
                          }
                        } else if (step.id === 'image') {
                          // The provider may have succeeded while cloud save failed.
                          // Recover that take without buying another image.
                          retrySucceeded = mediaUrlsRef.current.image
                            ? await handleCreateProject()
                            : await handleGenerateImage(outputs.visual);
                        } else if (step.id === 'video') {
                          const previousVideo = mediaUrlsRef.current.video;
                          await handleGenerateVideo(outputs.video);
                          retrySucceeded = Boolean(mediaUrlsRef.current.video && mediaUrlsRef.current.video !== previousVideo);
                        } else if (step.id === 'mux') {
                          const muxVideo = mediaUrlsRef.current.video;
                          const muxAudio = mediaUrlsRef.current.mixedAudio || mediaUrlsRef.current.audio;
                          if (muxVideo && muxAudio) retrySucceeded = await autoMuxVideoWithAudio(muxVideo, muxAudio, headers);
                        } else if (step.id === 'final') {
                          retrySucceeded = await handleCreateFinalMix();
                        }
                        updatePipelineStep(
                          step.id,
                          retrySucceeded ? 'done' : 'error',
                          retrySucceeded ? '' : ((step.id === 'beat-audio' || step.id === 'vocals') && lastAudioErrorRef.current
                            ? lastAudioErrorRef.current : 'This step did not finish. Review the saved outputs before retrying.')
                        );
                      } catch (retryErr) {
                        console.error('[Orchestrator] Pipeline retry error:', retryErr);
                        updatePipelineStep(step.id, 'error', retryErr?.message || `Retry failed for ${step.label}.`);
                        toast.error(`Retry failed for: ${step.label}`, { id: 'orch-retry' });
                      } finally {
                        retryStepLock.current = false;
                        setRetryingStep(null);
                      }
                    }}
                    style={{
                      padding: '2px 8px',
                      borderRadius: '4px',
                      background: retryingStep === step.id ? "var(--studio-accent-soft, #f0ded2)" : "var(--studio-accent-soft, #f0ded2)",
                      border: "1px solid var(--studio-border, #d8d5c9)",
                      color: retryingStep === step.id ? "var(--studio-danger, #9a4033)" : "var(--studio-danger, #9a4033)",
                      fontSize: '0.65rem',
                      fontWeight: '600',
                      cursor: retryingStep === step.id ? 'not-allowed' : 'pointer'
                    }}
                  >
                    {retryingStep === step.id ? 'Retrying…'
                      : step.id === 'image' && mediaUrls.image ? 'Retry saving artwork'
                      : step.id === 'vocals' && (mediaUrls.vocals || mediaUrls.lyricsVocal) ? 'Retry saving vocals' : 'Retry this step'}
                  </button>
                )}
                {step.status === 'active' && step.startTime && (
                  <span style={{ fontSize: '0.7rem', color: "var(--studio-sage, #566954)" }}>
                    ...
                  </span>
                )}
              </div>
            ))}
          </div>
        )}

        {/* Advanced-only sections hidden in Quick Mode */}
        {!quickMode && (
          <>
        {/* ── Configuration Row ── collapsible */}
        <div style={{ marginBottom: '6px', borderRadius: '14px', overflow: 'hidden', border: expandedSections.config ? "1px solid var(--studio-border, #d8d5c9)" : "1px solid var(--studio-border, #d8d5c9)", background: expandedSections.config ? "var(--studio-surface-alt, #e4e8dc)" : "var(--studio-surface, #fbf8f1)" }}>
          <button onClick={() => toggleSection('config')} style={{ width: '100%', display: 'flex', alignItems: 'center', gap: '12px', padding: '13px 18px', background: 'transparent', border: 'none', cursor: 'pointer', color: "var(--studio-ink, #202724)", textAlign: 'left', WebkitTapHighlightColor: 'transparent' }}>
            <div style={{ width: '28px', height: '28px', borderRadius: '8px', background: expandedSections.config ? "var(--studio-surface-alt, #e4e8dc)" : "var(--studio-surface, #fbf8f1)", border: `1px solid ${expandedSections.config ? "var(--studio-border, #d8d5c9)" : "var(--studio-border, #d8d5c9)"}`, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}><Settings size={13} color={expandedSections.config ? "var(--studio-sage, #566954)" : "var(--studio-muted, #646c64)"} /></div>
            <span style={{ flex: 1, fontSize: '0.85rem', fontWeight: '600', color: expandedSections.config ? "var(--studio-sage, #566954)" : "var(--studio-muted, #646c64)" }}>Production Settings</span>
            <span style={{ fontSize: '0.68rem', color: "var(--studio-muted, #646c64)", marginRight: '8px', fontVariantNumeric: 'tabular-nums' }}>{style} · {projectBpm} BPM · {language}</span>
            <div style={{ color: "var(--studio-muted, #646c64)", transition: 'transform 0.3s ease', transform: expandedSections.config ? 'rotate(180deg)' : 'none' }}><ChevronDown size={15} /></div>
          </button>
          {expandedSections.config && (
            <div style={{ padding: '14px 16px 16px', borderTop: "1px solid var(--studio-border, #d8d5c9)" }}>
        <div style={{ 
          display: 'grid', 
          gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))',
          gap: '10px',
          marginBottom: '20px'
        }}>
          {[
            { label: 'Language', value: language, setter: setLanguage, options: ALL_LANGUAGES },
            { label: 'Genre', value: style, setter: (val) => applyGenrePreset(val), options: ALL_GENRES },
            { label: 'Project BPM', value: projectBpm, setter: setProjectBpm, options: [70, 80, 90, 100, 110, 120, 130, 140, 150, 160] },
            { label: 'Timing Mode', value: useBars ? 'Bars' : 'Seconds', setter: (val) => setUseBars(val === 'Bars'), options: ['Bars', 'Seconds'] },
            { label: 'Musical Bars', value: bars, setter: setBars, options: [4, 8, 16, 32, 64], hidden: !useBars },
            { label: 'Target Duration', value: duration, setter: setDuration, options: [15, 30, 60, 90, 120, 180, 240, 300], hidden: useBars },
            { label: 'Structure', value: structure, setter: setStructure, options: ['Full Song', 'Radio Edit', 'Extended', 'Loop', 'Intro', 'Verse', 'Chorus', 'Outro'] },
            { label: 'AI Model', value: model, setter: setModel, options: ['Gemini 2.5 Flash', 'Gemini 2.5 Pro', 'Gemini 2.5 Flash Lite'] },
            { label: 'Mood', value: mood, setter: setMood, options: ['Chill', 'Energetic', 'Dark', 'Happy', 'Epic', 'Mysterious', 'Dreamy'] },
            { label: 'Stem Mode', value: stemType, setter: setStemType, options: ['Full Mix', 'Drums Only', 'No Drums', 'Melody Only', 'Bass Only'] }
          ].filter(c => !c.hidden).map(config => (
            <div key={config.label}>
              <label style={{ 
                display: 'block', 
                fontSize: '0.7rem', 
                color: "var(--studio-muted, #646c64)",
                marginBottom: '6px',
                textTransform: 'uppercase',
                fontWeight: '600',
                letterSpacing: '0.05em'
              }}>
                {config.label}
              </label>
              <select
                value={config.value}
                onChange={(e) => {
                  const val = e.target.value;
                  if (['Musical Bars', 'Project BPM', 'Target Duration'].includes(config.label)) {
                    config.setter(parseInt(val));
                  } else {
                    config.setter(val);
                  }
                }}
                style={{
                  width: '100%',
                  padding: '12px 14px',
                  borderRadius: '10px',
                  background: "var(--studio-surface-alt, #e4e8dc)",
                  border: "1px solid var(--studio-border, #d8d5c9)",
                  color: "var(--studio-ink, #202724)",
                  fontSize: '0.85rem',
                  cursor: 'pointer',
                  outline: 'none',
                  minHeight: '48px',
                  WebkitAppearance: 'none',
                  appearance: 'none',
                  backgroundImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12'%3E%3Cpath fill='%23888' d='M6 8L1 3h10z'/%3E%3C/svg%3E")`,
                  backgroundRepeat: 'no-repeat',
                  backgroundPosition: 'right 12px center'
                }}
              >
                {config.options.map(opt => (
                  <option key={opt} value={opt} style={{ background: "var(--studio-surface, #fbf8f1)" }}>{opt}</option>
                ))}
              </select>
            </div>
          ))}
          
          {/* Udio-style Musicality Toggle */}
          <div style={{ display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>
             <label style={{ fontSize: '0.7rem', color: "var(--studio-muted, #646c64)", marginBottom: '6px', textTransform: 'uppercase', fontWeight: '600' }}>
               High Musicality (Udio)
             </label>
             <button 
               onClick={() => setHighMusicality(!highMusicality)}
               style={{
                 height: '48px',
                 borderRadius: '10px',
                 background: highMusicality ? "var(--studio-surface-alt, #e4e8dc)" : "var(--studio-surface-alt, #e4e8dc)",
                 border: `1px solid ${highMusicality ? "var(--studio-border, #d8d5c9)" : "var(--studio-border, #d8d5c9)"}`,
                 color: highMusicality ? "var(--studio-sage, #566954)" : "var(--studio-muted, #646c64)",
                 display: 'flex',
                 alignItems: 'center',
                 gap: '8px',
                 justifyContent: 'center',
                 cursor: 'pointer',
                 transition: 'all 0.2s'
               }}
             >
               <Music size={14} />
               {highMusicality ? 'Enabled' : 'Disabled'}
             </button>
          </div>

          {/* Seed Control (Riffusion/Suno) */}
          <div style={{ display: 'flex', flexDirection: 'column' }}>
             <label style={{ fontSize: '0.7rem', color: "var(--studio-muted, #646c64)", marginBottom: '6px', textTransform: 'uppercase', fontWeight: '600' }}>
               Generation Seed
             </label>
             <div style={{ display: 'flex', gap: '4px' }}>
                <input 
                  type="number"
                  value={seed}
                  onChange={(e) => setSeed(parseInt(e.target.value))}
                  style={{
                    flex: 1,
                    height: '48px',
                    padding: '0 12px',
                    borderRadius: '10px 0 0 10px',
                    background: "var(--studio-surface-alt, #e4e8dc)",
                    border: "1px solid var(--studio-border, #d8d5c9)",
                    color: "var(--studio-ink, #202724)",
                    fontSize: '0.8rem',
                    outline: 'none'
                  }}
                  placeholder="Random"
                />
                <button 
                  onClick={() => setSeed(Math.floor(Math.random() * 1000000))}
                  style={{
                    padding: '0 12px',
                    borderRadius: '0 10px 10px 0',
                    background: "var(--studio-surface, #fbf8f1)",
                    border: "1px solid var(--studio-border, #d8d5c9)",
                    borderLeft: 'none',
                    color: "var(--studio-muted, #646c64)",
                    cursor: 'pointer'
                  }}
                  title="Randomize Seed"
                >
                  <RefreshCw size={14} />
                </button>
             </div>
          </div>
        </div>
            </div>
          )}
        </div>

        {/* ── Output Format Presets ── collapsible */}
        <div style={{ marginBottom: '6px', borderRadius: '14px', overflow: 'hidden', border: expandedSections.outputPresets ? "1px solid var(--studio-border, #d8d5c9)" : "1px solid var(--studio-border, #d8d5c9)", background: expandedSections.outputPresets ? "var(--studio-surface-alt, #e4e8dc)" : "var(--studio-surface, #fbf8f1)" }}>
          <button onClick={() => toggleSection('outputPresets')} style={{ width: '100%', display: 'flex', alignItems: 'center', gap: '12px', padding: '13px 18px', background: 'transparent', border: 'none', cursor: 'pointer', color: "var(--studio-ink, #202724)", textAlign: 'left', WebkitTapHighlightColor: 'transparent' }}>
            <div style={{ width: '28px', height: '28px', borderRadius: '8px', background: expandedSections.outputPresets ? "var(--studio-surface-alt, #e4e8dc)" : "var(--studio-surface, #fbf8f1)", border: `1px solid ${expandedSections.outputPresets ? "var(--studio-border, #d8d5c9)" : "var(--studio-border, #d8d5c9)"}`, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}><Disc size={13} color={expandedSections.outputPresets ? "var(--studio-sage, #566954)" : "var(--studio-muted, #646c64)"} /></div>
            <span style={{ flex: 1, fontSize: '0.85rem', fontWeight: '600', color: expandedSections.outputPresets ? "var(--studio-sage, #566954)" : "var(--studio-muted, #646c64)" }}>Output Format</span>
            <span style={{ fontSize: '0.68rem', color: "var(--studio-muted, #646c64)", marginRight: '8px' }}>{selectedOutputPreset}</span>
            <div style={{ color: "var(--studio-muted, #646c64)", transition: 'transform 0.3s ease', transform: expandedSections.outputPresets ? 'rotate(180deg)' : 'none' }}><ChevronDown size={15} /></div>
          </button>
          {expandedSections.outputPresets && (
            <div style={{ padding: '14px 16px 16px', borderTop: "1px solid var(--studio-border, #d8d5c9)" }}>
        {/* Output Format Preset Selector */}
        <div style={{
          display: 'flex',
          gap: '8px',
          flexWrap: 'wrap',
          marginBottom: '20px',
          alignItems: 'center'
        }}>
          <span style={{
            fontSize: '0.7rem',
            color: "var(--studio-muted, #646c64)",
            fontWeight: '600',
            textTransform: 'uppercase',
            letterSpacing: '0.05em',
            marginRight: '4px'
          }}>
            Output For:
          </span>
          {Object.entries(OUTPUT_PRESETS).map(([name, preset]) => (
            <button
              key={name}
              onClick={() => applyOutputPreset(name)}
              style={{
                padding: '6px 12px',
                borderRadius: '20px',
                background: selectedOutputPreset === name ? "var(--studio-surface-alt, #e4e8dc)" : "var(--studio-surface, #fbf8f1)",
                border: `1px solid ${selectedOutputPreset === name ? "var(--studio-border, #d8d5c9)" : "var(--studio-border, #d8d5c9)"}`,
                color: selectedOutputPreset === name ? "var(--studio-sage, #566954)" : "var(--studio-muted, #646c64)",
                fontSize: '0.75rem',
                fontWeight: selectedOutputPreset === name ? '600' : '400',
                cursor: 'pointer',
                transition: 'all 0.2s',
                display: 'flex',
                alignItems: 'center',
                gap: '4px',
                whiteSpace: 'nowrap'
              }}
            >
              <span>{preset.icon}</span> {name}
            </button>
          ))}
        </div>
            </div>
          )}
        </div>

        {/* ── Arrangement Editor ── collapsible */}
        <div style={{ marginBottom: '6px', borderRadius: '14px', overflow: 'hidden', border: expandedSections.arrangement ? "1px solid var(--studio-border, #d8d5c9)" : "1px solid var(--studio-border, #d8d5c9)", background: expandedSections.arrangement ? "var(--studio-surface-alt, #e4e8dc)" : "var(--studio-surface, #fbf8f1)" }}>
          <button onClick={() => toggleSection('arrangement')} style={{ width: '100%', display: 'flex', alignItems: 'center', gap: '12px', padding: '13px 18px', background: 'transparent', border: 'none', cursor: 'pointer', color: "var(--studio-ink, #202724)", textAlign: 'left', WebkitTapHighlightColor: 'transparent' }}>
            <div style={{ width: '28px', height: '28px', borderRadius: '8px', background: expandedSections.arrangement ? "var(--studio-surface-alt, #e4e8dc)" : "var(--studio-surface, #fbf8f1)", border: `1px solid ${expandedSections.arrangement ? "var(--studio-border, #d8d5c9)" : "var(--studio-border, #d8d5c9)"}`, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}><Music size={13} color={expandedSections.arrangement ? "var(--studio-sage, #566954)" : "var(--studio-muted, #646c64)"} /></div>
            <span style={{ flex: 1, fontSize: '0.85rem', fontWeight: '600', color: expandedSections.arrangement ? "var(--studio-sage, #566954)" : "var(--studio-muted, #646c64)" }}>Song Arrangement</span>
            <span style={{ fontSize: '0.68rem', color: "var(--studio-muted, #646c64)", marginRight: '8px' }}>{structure}</span>
            <div style={{ color: "var(--studio-muted, #646c64)", transition: 'transform 0.3s ease', transform: expandedSections.arrangement ? 'rotate(180deg)' : 'none' }}><ChevronDown size={15} /></div>
          </button>
          {expandedSections.arrangement && (
            <div style={{ padding: '4px 0 0', borderTop: "1px solid var(--studio-border, #d8d5c9)" }}>
        {/* Arrangement Editor — Visual Song Structure Builder */}
        <Suspense fallback={<div style={{ padding: '20px', color: "var(--studio-muted, #646c64)", fontSize: '0.85rem' }}>Loading arrangement editor...</div>}>
          <ArrangementEditor
            bpm={projectBpm}
            genre={style}
            isMobile={isMobile}
            arrangement={arrangementSections}
            onArrangementChange={setArrangementSections}
          />
        </Suspense>
            </div>
          )}
        </div>

        {/* ── Agent Selection ── collapsible */}
        <div style={{ marginBottom: '6px', borderRadius: '14px', overflow: 'hidden', border: expandedSections.agentSelection ? "1px solid var(--studio-border, #d8d5c9)" : "1px solid var(--studio-border, #d8d5c9)", background: expandedSections.agentSelection ? "var(--studio-surface-alt, #e4e8dc)" : "var(--studio-surface, #fbf8f1)" }}>
          <button onClick={() => toggleSection('agentSelection')} style={{ width: '100%', display: 'flex', alignItems: 'center', gap: '12px', padding: '13px 18px', background: 'transparent', border: 'none', cursor: 'pointer', color: "var(--studio-ink, #202724)", textAlign: 'left', WebkitTapHighlightColor: 'transparent' }}>
            <div style={{ width: '28px', height: '28px', borderRadius: '8px', background: expandedSections.agentSelection ? "var(--studio-surface-alt, #e4e8dc)" : "var(--studio-surface, #fbf8f1)", border: `1px solid ${expandedSections.agentSelection ? "var(--studio-border, #d8d5c9)" : "var(--studio-border, #d8d5c9)"}`, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}><Users size={13} color={expandedSections.agentSelection ? "var(--studio-sage, #566954)" : "var(--studio-muted, #646c64)"} /></div>
            <span style={{ flex: 1, fontSize: '0.85rem', fontWeight: '600', color: expandedSections.agentSelection ? "var(--studio-sage, #566954)" : "var(--studio-muted, #646c64)" }}>Generator Agents</span>
            <span style={{ fontSize: '0.68rem', fontWeight: '700', color: "var(--studio-sage, #566954)", background: "var(--studio-surface-alt, #e4e8dc)", padding: '2px 9px', borderRadius: '20px', border: "1px solid var(--studio-border, #d8d5c9)", marginRight: '8px' }}>{Object.values(selectedAgents).filter(Boolean).length}/4</span>
            <div style={{ color: "var(--studio-muted, #646c64)", transition: 'transform 0.3s ease', transform: expandedSections.agentSelection ? 'rotate(180deg)' : 'none' }}><ChevronDown size={15} /></div>
          </button>
          {expandedSections.agentSelection && (
            <div style={{ padding: '14px 16px 16px', borderTop: "1px solid var(--studio-border, #d8d5c9)" }}>
        {/* Agent Selection */}
        <div style={{
          background: "var(--studio-surface, #fbf8f1)",
          borderRadius: '16px',
          padding: isMobile ? '16px' : '20px',
          border: "1px solid var(--studio-border, #d8d5c9)",
          marginBottom: '24px'
        }}>
          <div style={{ 
            display: 'flex', 
            alignItems: isMobile ? 'flex-start' : 'center', 
            justifyContent: 'space-between',
            gap: '8px', 
            marginBottom: '16px',
            flexWrap: 'wrap',
            flexDirection: isMobile ? 'column' : 'row'
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Users size={isMobile ? 14 : 16} color="var(--studio-muted, #646c64)" />
              <span style={{ 
                fontSize: isMobile ? '0.75rem' : '0.8rem', 
                color: "var(--studio-muted, #646c64)",
                fontWeight: '600',
                textTransform: 'uppercase',
                letterSpacing: '0.05em'
              }}>
                Choose Your Generators
              </span>
              <span style={{
                padding: '2px 8px',
                borderRadius: '10px',
                background: "var(--studio-surface-alt, #e4e8dc)",
                color: "var(--studio-sage, #566954)",
                fontSize: '0.7rem',
                fontWeight: '600'
              }}>
                {Object.values(selectedAgents).filter(Boolean).length} / 4 active {selectedAgents.lyrics ? '+ Vocals' : ''}
              </span>
            </div>
          </div>
          
          <div style={{ 
            display: 'grid', 
            gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
            gap: '12px'
          }}>
            {GENERATOR_SLOTS.map(slot => (
              <div key={slot.key}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '6px' }}>
                  <label style={{ 
                    fontSize: '0.7rem', 
                    color: 'var(--studio-accent, #a34229)',
                    fontWeight: '500'
                  }}>
                    {slot.title} <span style={{ opacity: 0.6, fontWeight: '400' }}>— {slot.subtitle}</span>
                  </label>
                  {selectedAgents[slot.key] && (
                    <div 
                      title={`${AGENTS.find(a => a.id === selectedAgents[slot.key])?.name} Capabilities:\n• ${AGENTS.find(a => a.id === selectedAgents[slot.key])?.capabilities?.join('\n• ')}`}
                      style={{ color: "var(--studio-muted, #646c64)", cursor: 'help' }}
                    >
                      <CircleHelp size={12} />
                    </div>
                  )}
                </div>
                <select
                  aria-label={`${slot.title} generator`}
                  disabled={isGenerating}
                  value={selectedAgents[slot.key] || ''}
                  onChange={(e) => setSelectedAgents(prev => ({ 
                    ...prev, 
                    [slot.key]: e.target.value || null 
                  }))}
                  style={{
                    width: '100%',
                    padding: '10px 12px',
                    borderRadius: '10px',
                    background: selectedAgents[slot.key] ? "var(--studio-surface-alt, #e4e8dc)" : "var(--studio-surface-alt, #e4e8dc)",
                    border: `1px solid ${selectedAgents[slot.key] ? slot.color + '60' : "var(--studio-border, #d8d5c9)"}`,
                    color: selectedAgents[slot.key] ? "var(--studio-ink, #202724)" : "var(--studio-muted, #646c64)",
                    fontSize: '0.85rem',
                    cursor: 'pointer',
                    outline: 'none'
                  }}
                >
                  <option value="" style={{ background: "var(--studio-surface, #fbf8f1)" }}>— None —</option>
                  {AGENTS.filter(a => {
                    // Filter based on user tier
                    if (userPlan === 'Pro') return true; // Pro sees all
                    if (userPlan === 'Monthly') return a.tier === 'free' || a.tier === 'monthly';
                    return a.tier === 'free'; // Default/Free tier
                  }).filter(a => {
                    // Additional filter for logic pairing
                    if (slot.key === 'lyrics') return a.category === 'Music Creation' || a.category === 'Pro Performer' || a.id === 'ghost' || a.id === 'vocal-arch';
                    if (slot.key === 'audio') return a.category === 'Pro Producer' || a.category === 'Music Creation' || a.id === 'beat' || a.id === 'beat-arch';
                    if (slot.key === 'visual') return a.category === 'Visual Identity' || a.id === 'album';
                    if (slot.key === 'video') return a.category === 'Visual Identity' || a.id === 'video-creator';
                    return true;
                  }).map(agent => (
                    <option 
                      key={agent.id} 
                      value={agent.id} 
                      style={{ background: "var(--studio-surface, #fbf8f1)" }}
                      disabled={agent.comingSoon}
                    >
                      {agent.name} {agent.comingSoon ? '(Coming Soon)' : (agent.isBeta ? '(Beta)' : '')}
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </div>
        </div>
            </div>
          )}
        </div>




        {/* ═══════════════════════════════════════════════════════════════ */}
        {/* VOCAL PERFORMANCE ENGINE — Premium Voice Production Suite       */}
        {/* ═══════════════════════════════════════════════════════════════ */}
        {(outputFormat === 'music' || outputs.lyrics) && (
          <div style={{ marginTop: '6px', borderRadius: '14px', overflow: 'hidden', border: expandedSections.vocalEngine ? "1px solid var(--studio-border, #d8d5c9)" : "1px solid var(--studio-border, #d8d5c9)", background: expandedSections.vocalEngine ? "var(--studio-accent-soft, #f0ded2)" : "var(--studio-surface, #fbf8f1)", boxShadow: expandedSections.vocalEngine ? "none" : 'none' }}>
            {/* Vocal Engine Accordion Header */}
            <button id="advanced-vocal-settings" type="button" aria-expanded={expandedSections.vocalEngine} onClick={() => toggleSection('vocalEngine')} style={{ width: '100%', display: 'flex', alignItems: 'center', gap: '12px', padding: '13px 18px', background: 'transparent', border: 'none', cursor: 'pointer', color: "var(--studio-ink, #202724)", textAlign: 'left', WebkitTapHighlightColor: 'transparent', position: 'relative' }}>
              {expandedSections.vocalEngine && <div style={{ position: 'absolute', top: 0, left: 0, right: 0, height: '2px', background: "linear-gradient(135deg, var(--studio-surface, #fbf8f1), var(--studio-accent-soft, #f0ded2))" }} />}
              <div style={{ width: '32px', height: '32px', borderRadius: '9px', background: expandedSections.vocalEngine ? "var(--studio-accent-soft, #f0ded2)" : "var(--studio-surface, #fbf8f1)", border: `1px solid ${expandedSections.vocalEngine ? "var(--studio-border, #d8d5c9)" : "var(--studio-border, #d8d5c9)"}`, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                <Mic size={15} color={expandedSections.vocalEngine ? "var(--studio-warning, #806023)" : "var(--studio-muted, #646c64)"} />
              </div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <span style={{ fontSize: '0.88rem', fontWeight: '700', color: expandedSections.vocalEngine ? "var(--studio-accent, #a34229)" : "var(--studio-muted, #646c64)" }}>Vocal controls</span>
                  {currentDelivery.ready.vocals && <span style={{ fontSize: '0.58rem', fontWeight: '700', color: "var(--studio-sage, #566954)", background: "var(--studio-surface-alt, #e4e8dc)", padding: '2px 7px', borderRadius: '20px', border: "1px solid var(--studio-border, #d8d5c9)" }}>✓ Vocals Ready</span>}
                </div>
                <p style={{ margin: '2px 0 0', fontSize: '0.72rem', color: "var(--studio-muted, #646c64)" }}>
                  {outputFormat === 'music'
                    ? 'Sung vocals, melody, harmony, and a matched arrangement'
                    : 'Narration voices, cloning, and delivery control'}
                </p>
              </div>
              <div style={{ color: "var(--studio-muted, #646c64)", flexShrink: 0, transition: 'transform 0.3s ease', transform: expandedSections.vocalEngine ? 'rotate(180deg)' : 'none' }}><ChevronDown size={15} /></div>
            </button>

            {expandedSections.vocalEngine && (
          <div style={{
            background: "linear-gradient(135deg, var(--studio-surface, #fbf8f1), var(--studio-accent-soft, #f0ded2))",
            padding: isMobile ? '20px' : '28px',
            position: 'relative',
            overflow: 'hidden',
            borderTop: "1px solid var(--studio-border, #d8d5c9)"
          }}>
            {/* ── Preview Section ── */}
            {outputFormat === 'music' && <p style={{ margin: '0 0 16px', color: 'var(--studio-muted)', fontSize: '0.82rem', lineHeight: 1.6 }}>
              Each new vocal comes with matching accompaniment and a song master. It becomes the current take; earlier takes stay in your library. Personal voice creates an audition of your approved lyrics excerpt.
            </p>}
            <div style={{
              display: 'grid',
              gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr',
              gap: '16px',
              marginBottom: '20px'
            }}>
              {/* Lyrics Preview */}
              <div style={{
                background: "var(--studio-surface-alt, #e4e8dc)",
                borderRadius: '14px',
                padding: '18px',
                border: "1px solid var(--studio-border, #d8d5c9)"
              }}>
                <div style={{
                  display: 'flex', alignItems: 'center', gap: '6px',
                  fontSize: '0.7rem',
                  color: "var(--studio-warning, #806023)",
                  fontWeight: '700',
                  textTransform: 'uppercase',
                  letterSpacing: '0.06em',
                  marginBottom: '12px'
                }}>
                  <FileText size={12} /> Lyrics Text
                </div>
                <div style={{
                  background: "var(--studio-surface-alt, #e4e8dc)",
                  borderRadius: '10px',
                  padding: '14px',
                  maxHeight: '320px',
                  overflowY: 'auto',
                  fontSize: '0.9rem',
                  lineHeight: '1.7',
                  color: "var(--studio-ink, #202724)",
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                  fontFamily: "'Georgia', 'Times New Roman', serif",
                  border: "1px solid var(--studio-border, #d8d5c9)"
                }}>
                  {outputs.lyrics || 'Your lyrics will appear here. You can set your voice before writing or generating lyrics.'}
                </div>
              </div>

              {/* Vocal Audio Preview */}
              <div style={{
                background: "var(--studio-surface-alt, #e4e8dc)",
                borderRadius: '14px',
                padding: '18px',
                border: "1px solid var(--studio-border, #d8d5c9)",
                display: 'flex',
                flexDirection: 'column'
              }}>
                <div style={{
                  display: 'flex', alignItems: 'center', gap: '6px',
                  fontSize: '0.7rem',
                  color: "var(--studio-warning, #806023)",
                  fontWeight: '700',
                  textTransform: 'uppercase',
                  letterSpacing: '0.06em',
                  marginBottom: '12px'
                }}>
                  <Music size={12} /> Vocal Audio
                </div>
                {vocalPlaybackSrc ? (
                  <div style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '12px',
                    flex: 1
                  }}>
                    <div style={{
                      background: "var(--studio-accent-soft, #f0ded2)",
                      borderRadius: '10px',
                      padding: '14px',
                      border: "1px solid var(--studio-border, #d8d5c9)"
                    }}>
                      <VocalTakePlayer key={vocalPlaybackSrc} src={vocalPlaybackSrc} label="Play generated vocal" />
                    </div>
                    <button
                      onClick={() => setShowVocalFullscreen(true)}
                      style={{
                        padding: '10px 16px',
                        borderRadius: '10px',
                        background: "var(--studio-surface-alt, #e4e8dc)",
                        border: "1px solid var(--studio-border, #d8d5c9)",
                        color: "var(--studio-accent, #a34229)",
                        fontWeight: '600',
                        fontSize: '0.8rem',
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '6px'
                      }}
                      aria-label="Open vocal audio fullscreen"
                    >
                      <Maximize2 size={14} />
                      Open Fullscreen
                    </button>

                    {/* Voice info badge */}
                    <div style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '8px',
                      padding: '10px 14px',
                      background: "linear-gradient(135deg, var(--studio-surface, #fbf8f1), var(--studio-accent-soft, #f0ded2))",
                      borderRadius: '10px',
                      border: "1px solid var(--studio-border, #d8d5c9)",
                      flexWrap: 'wrap'
                    }}>
                      <Zap size={12} color="var(--studio-warning, #806023)" fill="var(--studio-warning, #806023)" />
                      <span role="status" style={{ fontSize: '0.7rem', color: "var(--studio-muted, #646c64)" }}>
                        {audioReview.vocalIssue || 'Review this vocal take before release.'}
                      </span>
                      {outputFormat !== 'music' && elevenLabsVoiceId && (
                        <span style={{ fontSize: '0.6rem', padding: '2px 6px', borderRadius: '4px', background: "var(--studio-accent-soft, #f0ded2)", color: "var(--studio-warning, #806023)", fontWeight: '700' }}>ElevenLabs</span>
                      )}
                    </div>
                  </div>
                ) : (
                  <div style={{
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    minHeight: '160px',
                    color: "var(--studio-muted, #646c64)",
                    fontSize: '0.85rem',
                    textAlign: 'center',
                    gap: '14px',
                    flex: 1,
                    background: "var(--studio-surface-alt, #e4e8dc)",
                    borderRadius: '10px',
                    border: "1px dashed var(--studio-border, #d8d5c9)"
                  }}>
                    <div style={{
                      width: '48px', height: '48px', borderRadius: '50%',
                      background: "linear-gradient(135deg, var(--studio-surface, #fbf8f1), var(--studio-accent-soft, #f0ded2))",
                      display: 'flex', alignItems: 'center', justifyContent: 'center'
                    }}>
                      <Volume2 size={24} color="var(--studio-warning, #806023)" />
                    </div>
                    <span style={{ fontWeight: '600', color: "var(--studio-muted, #646c64)" }}>No vocal generated yet</span>
                    <span style={{ fontSize: '0.75rem', color: "var(--studio-muted, #646c64)", maxWidth: '200px' }}>
                      {hasVocalLyrics ? 'Choose your voice, then create the vocal take.' : 'Set up your voice now. Add lyrics before creating a vocal take.'}
                    </span>
                  </div>
                )}
              </div>
            </div>

            {/* ── Voice Engine Controls ── */}
            <div style={{
              background: "var(--studio-surface-alt, #e4e8dc)",
              borderRadius: '14px',
              padding: isMobile ? '16px' : '20px',
              border: "1px solid var(--studio-border, #d8d5c9)",
              marginBottom: '16px'
            }}>
              <div style={{
                display: 'flex', alignItems: 'center', gap: '8px',
                marginBottom: '14px', paddingBottom: '10px',
                borderBottom: "1px solid var(--studio-border, #d8d5c9)"
              }}>
                <Settings size={14} color="var(--studio-warning, #806023)" />
                <span style={{ fontSize: '0.75rem', fontWeight: '700', color: "var(--studio-warning, #806023)", textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                  {outputFormat === 'music' ? 'Vocal settings' : 'Voice Engine'}
                </span>
              </div>
              <div style={{ display: 'flex', gap: '12px', alignItems: 'center', flexWrap: 'wrap' }}>
              {outputFormat === 'music' ? <button type="button" className="btn-pill glass" onClick={openSongVoiceSettings}>Change song voice</button> : <select
                value={
                  (voiceStyle === 'cloned' && voiceSampleUrl) 
                    ? (savedVoices.find(v => v.url === voiceSampleUrl) ? `saved-${savedVoices.find(v => v.url === voiceSampleUrl).id}` : 'cloned')
                    : voiceStyle
                }
                onChange={(e) => {
                  const val = e.target.value;
                  if (val.startsWith('saved-')) {
                    const voiceId = val.replace('saved-', '');
                    const voice = savedVoices.find(v => v.id === voiceId);
                    const providerVoiceId = voice?.voiceId || (voice?.provider === 'elevenlabs-ivc' ? voice.id : null);
                    if (voice && providerVoiceId) {
                      setVoiceSampleUrl(voice.url || null);
                      setClonedVoiceId(providerVoiceId);
                      setElevenLabsVoiceId(providerVoiceId);
                      setVoiceSource('personal');
                      setVoiceStyle('cloned');
                    }
                  } else {
                    setVoiceSource(val === 'cloned' ? 'personal' : 'studio');
                    setVoiceStyle(val);
                  }
                }}
                style={{
                  padding: '10px 14px',
                  borderRadius: '10px',
                  background: "var(--studio-surface-alt, #e4e8dc)",
                  border: "1px solid var(--studio-border, #d8d5c9)",
                  color: "var(--studio-ink, #202724)",
                  fontSize: '0.85rem',
                  cursor: 'pointer',
                  outline: 'none'
                }}
              >
                <optgroup label="🎙️ Your Voice">
                  <option value="cloned" disabled={!personalVoiceStatus.available}>
                    {clonedVoiceId ? `✨ My Voice — ${personalVoiceStatus.label}` : '✨ My Voice (Create it below)'}
                  </option>
                  {savedVoices.filter(voice => voice.voiceId || voice.provider === 'elevenlabs-ivc').map(voice => (
                    <option key={voice.id} value={`saved-${voice.id}`}>🎙️ {voice.name || 'Saved Voice'}</option>
                  ))}
                </optgroup>
                <optgroup label="🔥 Studio Performers — Male">
                  <option value="singer">Original melodic singer</option>
                  <option value="rapper">Deep, commanding rapper</option>
                  <option value="rapper-melodic">Smooth melodic R&amp;B / rap singer</option>
                  <option value="rapper-young">Young, dynamic trap performer</option>
                </optgroup>
                <optgroup label="💜 Studio Performers — Female">
                  <option value="rapper-female">Powerful, bold rapper</option>
                  <option value="singer-female">Warm, soulful R&amp;B singer</option>
                  <option value="singer-female-pop">Bright, clear pop singer</option>
                </optgroup>
              </select>}

              {/* Righteous Quality / Output Format Selector */}
              <select
                value={outputFormat}
                onChange={(e) => setOutputFormat(e.target.value)}
                style={{
                  padding: '10px 14px',
                  borderRadius: '10px',
                  background: "var(--studio-surface-alt, #e4e8dc)",
                  border: "1px solid var(--studio-border, #d8d5c9)",
                  color: "var(--studio-ink, #202724)",
                  fontSize: '0.85rem',
                  cursor: 'pointer',
                  outline: 'none'
                }}
                title="Select Righteous Quality Output Format"
              >
                <option value="music">🎵 Release-focused Music Mix</option>
                <option value="social">📱 Social Media Ready</option>
                <option value="podcast">🎙️ Broadcast Podcast</option>
                <option value="tv">📺 TV/Commercial Ready</option>
              </select>

              {/* Voice Sample Upload */}
              {outputFormat !== 'music' && <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <input
                    type="file"
                    id="voice-sample-upload"
                    accept="audio/*"
                    onChange={handleUploadVoiceSample}
                    style={{ display: 'none' }}
                  />
                  <button
                    onClick={() => document.getElementById('voice-sample-upload').click()}
                    disabled={isUploadingSample}
                    style={{
                      padding: '10px 14px',
                      borderRadius: '10px',
                      background: voiceSampleUrl ? "var(--studio-surface-alt, #e4e8dc)" : "var(--studio-surface, #fbf8f1)",
                      border: voiceSampleUrl ? "1px solid var(--studio-border, #d8d5c9)" : "1px solid var(--studio-border, #d8d5c9)",
                      color: voiceSampleUrl ? "var(--studio-sage, #566954)" : "var(--studio-ink, #202724)",
                      fontSize: '0.85rem',
                      cursor: 'pointer',
                      flex: 1,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '6px',
                      transition: 'all 0.2s'
                    }}
                  >
                    {isUploadingSample ? <Loader2 size={16} className="spin" /> : <Mic size={16} />}
                    {voiceSampleUrl ? 'Voice Sample Attached ✓' : 'Upload Voice Sample'}
                  </button>
                  {voiceSampleUrl && (
                    <button
                      onClick={() => {
                        setVoiceSampleUrl(null);
                        if (voiceStyle === 'cloned') setVoiceStyle('rapper');
                      }}
                      style={{
                        background: "var(--studio-accent-soft, #f0ded2)",
                        border: "1px solid var(--studio-border, #d8d5c9)",
                        borderRadius: '10px',
                        color: "var(--studio-danger, #9a4033)",
                        cursor: 'pointer',
                        padding: '10px'
                      }}
                      title="Remove sample"
                    >
                      <X size={16} />
                    </button>
                  )}
                </div>

                {/* Premium ElevenLabs Input / Voice Selector */}
                {voiceStyle === 'cloned' && clonedVoiceId ? (
                  <div style={{ padding: '10px 14px', borderRadius: '10px', background: "var(--studio-surface-alt, #e4e8dc)",
                    border: "1px solid var(--studio-border, #d8d5c9)", color: personalVoiceStatus.available ? "var(--studio-sage, #566954)" : "var(--studio-warning, #806023)", fontSize: '0.85rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span>{personalVoiceStatus.label}</span>
                    <button 
                      onClick={() => handleDeleteVoice(clonedVoiceId)}
                      style={{ background: 'none', border: 'none', cursor: 'pointer', color: "var(--studio-danger, #9a4033)", padding: '2px', display: 'flex', transition: 'color 0.2s' }}
                      onMouseEnter={(e) => e.target.style.color = "#9a4033"}
                      onMouseLeave={(e) => e.target.style.color = "#9a4033"}
                      title="Permanently Delete Cloned Voice"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                ) : outputFormat !== 'music' && (vocalQuality === 'premium' || voiceStyle === 'cloned' || voiceStyle.startsWith('saved-')) && (
                  <div style={{ position: 'relative', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    {elVoices.length > 0 ? (
                      <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                        <select
                          value={elevenLabsVoiceId}
                          onChange={(e) => {
                            setElevenLabsVoiceId(e.target.value);
                            localStorage.setItem('studio_elevenlabs_voice_id', e.target.value);
                          }}
                          style={{
                            width: '100%',
                            padding: '10px 42px 10px 14px', // Right padding for trash icon
                            borderRadius: '10px',
                            background: "var(--studio-surface-alt, #e4e8dc)",
                            border: elevenLabsVoiceId ? "1px solid var(--studio-border, #d8d5c9)" : "1px solid var(--studio-border, #d8d5c9)",
                            color: "var(--studio-ink, #202724)",
                            fontSize: '0.85rem',
                            outline: 'none',
                            cursor: 'pointer',
                            appearance: 'none'
                          }}
                        >
                          <option value="">Auto (Best match for style)</option>
                          {(() => {
                            // Filter specifically for generated/cloned voices vs library voices if possible
                            const clonableVoices = elVoices.filter(v => v.category === 'cloned' || v.category === 'generated' || v.labels?.use_case === 'cloned');
                            const systemVoices = elVoices.filter(v => !clonableVoices.includes(v));

                            const renderGroup = (label, voices) => (
                              voices.length > 0 && (
                                <optgroup label={label}>
                                  {voices.map(voice => (
                                    <option key={voice.voice_id} value={voice.voice_id}>
                                      {voice.name} ({voice.labels?.accent || voice.labels?.use_case || (voice.category === 'cloned' ? 'Personal Clone' : 'Pro')})
                                    </option>
                                  ))}
                                </optgroup>
                              )
                            );

                            return (
                              <>
                                {renderGroup("Your Clones", clonableVoices)}
                                {renderGroup("Male Voices", systemVoices.filter(v => v.labels?.gender === 'male'))}
                                {renderGroup("Female Voices", systemVoices.filter(v => v.labels?.gender === 'female'))}
                                {renderGroup("Other Voices", systemVoices.filter(v => !['male','female'].includes(v.labels?.gender)))}
                              </>
                            );
                          })()}
                        </select>
                        
                        {/* Action Buttons for Select */}
                        <div style={{ position: 'absolute', right: '12px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                          {elevenLabsVoiceId && elVoices.find(v => v.voice_id === elevenLabsVoiceId)?.category === 'cloned' && (
                            <button
                              onClick={(e) => {
                                e.preventDefault();
                                handleDeleteVoice(elevenLabsVoiceId);
                              }}
                              style={{ 
                                background: 'none', 
                                border: 'none', 
                                cursor: 'pointer', 
                                color: "var(--studio-danger, #9a4033)",
                                padding: '4px',
                                display: 'flex', 
                                transition: 'color 0.2s',
                                zIndex: 10
                              }}
                              onMouseEnter={(e) => e.target.style.color = "#9a4033"}
                              onMouseLeave={(e) => e.target.style.color = "#9a4033"}
                              title="Delete this cloned voice"
                            >
                              <Trash2 size={14} />
                            </button>
                          )}
                          <ChevronDown size={14} color="var(--studio-muted, #646c64)" style={{ pointerEvents: 'none' }} />
                        </div>
                      </div>
                    ) : (
                      <input
                        type="text"
                        placeholder="ElevenLabs Voice ID (Optional for Premium)"
                        value={elevenLabsVoiceId}
                        onChange={(e) => {
                          setElevenLabsVoiceId(e.target.value);
                          localStorage.setItem('studio_elevenlabs_voice_id', e.target.value);
                        }}
                        style={{
                          width: '100%',
                          padding: '10px 14px',
                          borderRadius: '10px',
                          background: "var(--studio-surface-alt, #e4e8dc)",
                          border: elevenLabsVoiceId ? "1px solid var(--studio-border, #d8d5c9)" : "1px solid var(--studio-border, #d8d5c9)",
                          color: "var(--studio-ink, #202724)",
                          fontSize: '0.8rem',
                          outline: 'none'
                        }}
                      />
                    )}
                    {elevenLabsVoiceId && (
                      <div style={{ 
                        position: 'absolute', 
                        right: elVoices.length > 0 ? '30px' : '10px', 
                        top: '50%', 
                        transform: 'translateY(-50%)', 
                        display: 'flex', 
                        alignItems: 'center', 
                        gap: '4px', 
                        pointerEvents: 'none' 
                      }}>
                        <Zap size={10} color="var(--studio-warning, #806023)" fill="var(--studio-warning, #806023)" />
                        <span style={{ fontSize: '0.65rem', color: "var(--studio-warning, #806023)", fontWeight: 'bold' }}>PREMIUM</span>
                      </div>
                    )}
                  </div>
                )}
              </div>}

              {/* Saved Voices Library Mini-List */}
              {outputFormat !== 'music' && savedVoices.length > 0 && (
                <div style={{ marginTop: '8px', background: "var(--studio-surface, #fbf8f1)", borderRadius: '8px', padding: '10px' }}>
                  <div style={{ fontSize: '0.75rem', color: "var(--studio-muted, #646c64)", marginBottom: '6px', fontWeight: '600', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                    My Voice Library
                  </div>
                  <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                    {savedVoices.map(voice => (
                      <div 
                        key={voice.id}
                        onClick={() => {
                          setVoiceSampleUrl(voice.url);
                          setVoiceStyle('cloned');
                          toast.success(`Voice "${voice.name}" loaded`);
                        }}
                        style={{
                          background: voiceSampleUrl === voice.url ? "var(--studio-surface-alt, #e4e8dc)" : "var(--studio-surface, #fbf8f1)",
                          border: voiceSampleUrl === voice.url ? "1px solid var(--studio-border, #d8d5c9)" : "1px solid var(--studio-border, #d8d5c9)",
                          borderRadius: '20px',
                          padding: '4px 10px',
                          fontSize: '0.72rem',
                          color: "var(--studio-ink, #202724)",
                          cursor: 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          gap: '6px',
                          transition: 'all 0.2s'
                        }}
                      >
                        <User size={10} />
                        {voice.name || 'Voice'}
                        <X 
                          size={14} 
                          onClick={(e) => {
                            e.stopPropagation();
                            setDeleteVoiceTarget(voice);
                          }}
                          onMouseEnter={(e) => {
                            e.currentTarget.style.color = "#9a4033";
                            e.currentTarget.style.opacity = '1';
                            e.currentTarget.style.transform = 'scale(1.2)';
                          }}
                          onMouseLeave={(e) => {
                            e.currentTarget.style.color = 'inherit';
                            e.currentTarget.style.opacity = '0.7';
                            e.currentTarget.style.transform = 'scale(1)';
                          }}
                          style={{ 
                            marginLeft: '8px', 
                            opacity: 0.7, 
                            cursor: 'pointer',
                            padding: '2px',
                            background: "var(--studio-surface-alt, #e4e8dc)",
                            borderRadius: '4px',
                            transition: 'all 0.2s'
                          }}
                          aria-label={`Delete voice ${voice.name || 'Voice'}`}
                        />
                      </div>
                    ))}
                  </div>
                </div>
              )}
              
              {/* ── ElevenLabs Premium Voice Selector ── */}
              {outputFormat !== 'music' && elVoices.length > 0 && (
                <div style={{ width: '100%', marginTop: '4px' }}>
                  <div style={{ fontSize: '0.7rem', color: "var(--studio-warning, #806023)", fontWeight: '600', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: '6px', display: 'flex', alignItems: 'center', gap: '4px' }}>
                    <Zap size={10} color="var(--studio-warning, #806023)" fill="var(--studio-warning, #806023)" /> Premium Voice Engine
                  </div>
                  <select
                    value={elevenLabsVoiceId}
                    onChange={(e) => {
                      setElevenLabsVoiceId(e.target.value);
                      localStorage.setItem('studio_elevenlabs_voice_id', e.target.value);
                      if (e.target.value) setVoiceSampleUrl(null);
                    }}
                    style={{
                      width: '100%',
                      padding: '10px 14px',
                      borderRadius: '10px',
                      background: elevenLabsVoiceId ? "var(--studio-accent-soft, #f0ded2)" : "var(--studio-surface-alt, #e4e8dc)",
                      border: elevenLabsVoiceId ? "1px solid var(--studio-border, #d8d5c9)" : "1px solid var(--studio-border, #d8d5c9)",
                      color: elevenLabsVoiceId ? "var(--studio-warning, #806023)" : "var(--studio-muted, #646c64)",
                      fontSize: '0.85rem',
                      fontWeight: '600',
                      outline: 'none',
                      cursor: 'pointer'
                    }}
                  >
                    <option value="" style={{ background: "var(--studio-surface, #fbf8f1)", color: "var(--studio-muted, #646c64)" }}>
                      -- Select Premium Voice --
                    </option>
                    {(() => {
                      const males = elVoices.filter(v => v.labels?.gender === 'male');
                      const females = elVoices.filter(v => v.labels?.gender === 'female');
                      const other = elVoices.filter(v => !v.labels?.gender || (v.labels.gender !== 'male' && v.labels.gender !== 'female'));
                      return (
                        <>
                          {males.length > 0 && (
                            <optgroup label="Male Voices">
                              {males.map(voice => (
                                <option key={voice.voice_id} value={voice.voice_id} style={{ background: "var(--studio-surface, #fbf8f1)", color: "var(--studio-ink, #202724)" }}>
                                  {voice.name} ({voice.labels?.accent || voice.labels?.use_case || 'Pro'})
                                </option>
                              ))}
                            </optgroup>
                          )}
                          {females.length > 0 && (
                            <optgroup label="Female Voices">
                              {females.map(voice => (
                                <option key={voice.voice_id} value={voice.voice_id} style={{ background: "var(--studio-surface, #fbf8f1)", color: "var(--studio-ink, #202724)" }}>
                                  {voice.name} ({voice.labels?.accent || voice.labels?.use_case || 'Pro'})
                                </option>
                              ))}
                            </optgroup>
                          )}
                          {other.length > 0 && (
                            <optgroup label="Other Voices">
                              {other.map(voice => (
                                <option key={voice.voice_id} value={voice.voice_id} style={{ background: "var(--studio-surface, #fbf8f1)", color: "var(--studio-ink, #202724)" }}>
                                  {voice.name} ({voice.labels?.accent || voice.labels?.use_case || 'Pro'})
                                </option>
                              ))}
                            </optgroup>
                          )}
                        </>
                      );
                    })()}
                  </select>
                </div>
              )}

              {/* ── Reference Song Upload (Tone/Style Matching) ── */}
              {outputFormat !== 'music' && (
              <div style={{
                width: '100%',
                padding: '12px 14px',
                borderRadius: '10px',
                background: referenceSongUrl ? "var(--studio-surface-alt, #e4e8dc)" : "var(--studio-surface, #fbf8f1)",
                border: referenceSongUrl ? "1px solid var(--studio-border, #d8d5c9)" : "1px dashed var(--studio-border, #d8d5c9)",
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '10px'
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flex: 1, minWidth: 0 }}>
                  <div style={{
                    width: '32px', height: '32px', borderRadius: '8px', flexShrink: 0,
                    background: referenceSongUrl ? "var(--studio-surface-alt, #e4e8dc)" : "var(--studio-surface-alt, #e4e8dc)",
                    display: 'flex', alignItems: 'center', justifyContent: 'center'
                  }}>
                    <Disc size={16} color="var(--studio-sage, #566954)" />
                  </div>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: '0.7rem', color: referenceSongUrl ? "var(--studio-sage, #566954)" : "var(--studio-muted, #646c64)", fontWeight: '600', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                      Reference Song
                    </div>
                    <div style={{ fontSize: '0.75rem', color: "var(--studio-muted, #646c64)", overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {referenceSongUrl ? 'Style reference active' : 'Match tone, warmth & energy'}
                    </div>
                  </div>
                </div>
                <div style={{ display: 'flex', gap: '6px', flexShrink: 0 }}>
                  {referenceSongUrl && (
                    <button onClick={() => setReferenceSongUrl(null)} style={{ padding: '6px', background: 'none', border: 'none', color: "var(--studio-muted, #646c64)", cursor: 'pointer' }}>
                      <X size={14} />
                    </button>
                  )}
                  <label style={{
                    padding: '6px 12px', background: referenceSongUrl ? "var(--studio-surface-alt, #e4e8dc)" : "var(--studio-surface, #fbf8f1)",
                    borderRadius: '6px', fontSize: '0.75rem', cursor: 'pointer',
                    color: referenceSongUrl ? "var(--studio-sage, #566954)" : "var(--studio-ink, #202724)", fontWeight: '600',
                    display: 'flex', alignItems: 'center', gap: '4px'
                  }}>
                    <input type="file" accept="audio/*" style={{ display: 'none' }} onChange={handleUploadReferenceSong} />
                    {isUploadingReferenceSong ? <Loader2 size={12} className="spin" /> : referenceSongUrl ? '✓ Loaded' : 'Upload'}
                  </label>
                </div>
              </div>
              )}

              {/* Rap Style Selector - only show for rap voices */}
              {(voiceStyle === 'rapper' || voiceStyle === 'rapper-female' || voiceStyle === 'rapper-melodic' || voiceStyle === 'rapper-young' || voiceStyle === 'rapper-female-melodic') && (
                <select
                  value={rapStyle}
                  onChange={(e) => setRapStyle(e.target.value)}
                  style={{
                    padding: '10px 14px',
                    borderRadius: '10px',
                    background: "var(--studio-surface-alt, #e4e8dc)",
                    border: "1px solid var(--studio-border, #d8d5c9)",
                    color: "var(--studio-ink, #202724)",
                    fontSize: '0.85rem',
                    cursor: 'pointer',
                    outline: 'none'
                  }}
                >
                  <optgroup label="🔥 Rap Flow">
                    <option value="aggressive">💥 Aggressive</option>
                    <option value="melodic">🎵 Melodic</option>
                    <option value="trap">🔥 Trap (Triplets)</option>
                    <option value="drill">🇬🇧 Drill (UK)</option>
                    <option value="boom-bap">📻 Boom-Bap</option>
                    <option value="fast">⚡ Fast Flow</option>
                    <option value="chill">😎 Chill</option>
                    <option value="hype">🔊 Hype</option>
                  </optgroup>
                </select>
              )}
              
              {/* Genre Selector - only show for singers */}
              {(voiceStyle === 'singer' || voiceStyle === 'singer-female' || voiceStyle === 'singer-pop' || voiceStyle === 'singer-female-pop') && (
                <select
                  value={genre}
                  onChange={(e) => setGenre(e.target.value)}
                  style={{
                    padding: '10px 14px',
                    borderRadius: '10px',
                    background: "var(--studio-surface-alt, #e4e8dc)",
                    border: "1px solid var(--studio-border, #d8d5c9)",
                    color: "var(--studio-ink, #202724)",
                    fontSize: '0.85rem',
                    cursor: 'pointer',
                    outline: 'none'
                  }}
                >
                  <optgroup label="🎶 Popular">
                    <option value="r&b">💜 R&B / Soul</option>
                    <option value="pop">🌟 Pop</option>
                    <option value="hip-hop">🔥 Hip-Hop</option>
                    <option value="soul">🎷 Gospel/Soul</option>
                    <option value="country">🤠 Country</option>
                    <option value="rock">🎸 Rock</option>
                    <option value="indie">🌿 Indie</option>
                    <option value="acoustic">🎶 Acoustic</option>
                  </optgroup>
                  <optgroup label="🌍 World & Latin">
                    <option value="afrobeat">🥁 Afrobeat</option>
                    <option value="amapiano">🇿🇦 Amapiano</option>
                    <option value="reggae">🟢 Reggae</option>
                    <option value="dancehall">🔊 Dancehall</option>
                    <option value="reggaeton">💃 Reggaeton</option>
                    {LATIN_SONG_GENRES.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
                    <option value="latin-trap">🌴 Latin Trap</option>
                    <option value="bollywood">🎬 Bollywood</option>
                    <option value="k-pop">🇰🇷 K-Pop</option>
                    <option value="j-pop">🇯🇵 J-Pop</option>
                  </optgroup>
                  <optgroup label="🎹 Electronic & Dance">
                    <option value="electronic">⚡ Electronic / EDM</option>
                    <option value="disco">🪩 Disco</option>
                    <option value="funk">🕺 Funk</option>
                  </optgroup>
                  <optgroup label="🎵 Classic & Jazz">
                    <option value="jazz">🎺 Jazz</option>
                    <option value="gospel">⛪ Gospel</option>
                    <option value="classical">🎻 Classical</option>
                  </optgroup>
                  <optgroup label="🤘 Heavy">
                    <option value="metal">🤘 Metal</option>
                    <option value="punk">💀 Punk</option>
                  </optgroup>
                </select>
              )}

              {/* Advanced Vocal Synthesis Controls */}
              {outputFormat !== 'music' ? (
              <Suspense fallback={null}>
                <VocalSynthControls
                  pitchShift={vocalPitchShift}
                  speed={vocalSpeed}
                  vibrato={vocalVibrato}
                  expression={vocalExpression}
                  onPitchShiftChange={setVocalPitchShift}
                  onSpeedChange={setVocalSpeed}
                  onVibratoChange={setVocalVibrato}
                  onExpressionChange={setVocalExpression}
                  voiceStyle={voiceStyle}
                  rapStyle={rapStyle}
                  onVoiceStyleChange={setVoiceStyle}
                  onRapStyleChange={setRapStyle}
                  isMobile={isMobile}
                />
              </Suspense>
              ) : <p style={{ fontSize: '0.8rem', color: 'var(--studio-muted)', lineHeight: 1.5 }}>
                Musical delivery follows your genre, lyrics, tempo and song direction. Speech speed, pitch and vibrato controls do not apply to this song engine. Adjust individual stems in the producer canvas after listening.
              </p>}
              </div>
            </div>

            {/* ── Action Buttons ── */}
            <div style={{
              display: 'flex',
              gap: '10px',
              alignItems: 'center',
              flexWrap: 'wrap'
            }}>
              <button
                onClick={() => {
                  devLog('[Create Vocal Button] CLICKED!');
                  handleGenerateVocals();
                }}
                disabled={generatingMedia.vocals || !hasVocalLyrics}
                style={{
                  padding: '12px 28px',
                  borderRadius: '12px',
                  background: generatingMedia.vocals
                    ? "var(--studio-accent-soft, #f0ded2)"
                    : "linear-gradient(135deg, var(--studio-surface, #fbf8f1), var(--studio-accent-soft, #f0ded2))",
                  border: "1px solid var(--studio-border, #d8d5c9)",
                  color: "var(--studio-warning, #806023)",
                  fontWeight: '700',
                  fontSize: '0.9rem',
                  cursor: generatingMedia.vocals ? 'not-allowed' : 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                  opacity: generatingMedia.vocals ? 0.7 : 1,
                  letterSpacing: '0.02em',
                  transition: 'all 0.2s'
                }}
              >
                {generatingMedia.vocals ? (
                  <>
                    <Loader2 size={16} className="spin" />
                    Generating Vocal...
                  </>
                ) : (
                  <>
                    <Zap size={16} fill="var(--studio-warning, #806023)" />
                    Create Vocal
                  </>
                )}
              </button>

              {/* Copy Lyrics Button */}
              <button
                disabled={!outputs.lyrics}
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(outputs.lyrics);
                    toast.success('Lyrics copied!');
                  } catch {
                    toast.error('Clipboard access was blocked. Select the lyrics and copy them manually.');
                  }
                }}
                style={{
                  padding: '10px 16px',
                  borderRadius: '10px',
                  background: "var(--studio-surface, #fbf8f1)",
                  border: "1px solid var(--studio-border, #d8d5c9)",
                  color: "var(--studio-muted, #646c64)",
                  fontWeight: '500',
                  fontSize: '0.85rem',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px'
                }}
              >
                <Copy size={14} />
                Copy Lyrics
              </button>

              {mediaUrls.lyricsVocal && (
                <button
                  onClick={async () => {
                    try {
                      toast.loading('Preparing download...', { id: 'dl-vocal' });
                      const fileName = await downloadVerifiedMedia(mediaUrls.lyricsVocal, `${songIdea || 'lyrics'}-vocal`);
                      toast.success(`Download started: ${fileName}`, { id: 'dl-vocal' });
                    } catch (error) {
                      devWarn('[DownloadVocal] Error:', error);
                      toast.error(`Vocal download failed: ${error.message}. Retry when the media is available.`, { id: 'dl-vocal', duration: 9000 });
                    }
                  }}
                  style={{
                    padding: '10px 16px',
                    borderRadius: '10px',
                    background: "var(--studio-surface-alt, #e4e8dc)",
                    border: "1px solid var(--studio-border, #d8d5c9)",
                    color: "var(--studio-sage, #566954)",
                    fontWeight: '600',
                    fontSize: '0.85rem',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px'
                  }}
                >
                  <Download size={14} />
                  Download Audio
                </button>
              )}
            </div>
          </div>
        )}
          </div>
        )}

        {/* End of advanced-only sections */}
        </>
        )}

        {/* ════════════════════════════════════════════════════════════ */}
        {/* YOUR ASSETS — Voice Samples, Artist Image, Reference Audio */}
        {/* ════════════════════════════════════════════════════════════ */}
        <div style={{
          marginBottom: '6px',
          background: showAssets ? "var(--studio-surface-alt, #e4e8dc)" : "var(--studio-surface, #fbf8f1)",
          borderRadius: '14px',
          border: showAssets ? "1px solid var(--studio-border, #d8d5c9)" : "1px solid var(--studio-border, #d8d5c9)",
          overflow: 'hidden'
        }}>
          {/* Header with collapse toggle */}
          <button
            onClick={() => setShowAssets(!showAssets)}
            aria-expanded={showAssets}
            aria-controls="song-optional-inputs"
            style={{
              width: '100%',
              display: 'flex',
              alignItems: 'center',
              gap: '12px',
              padding: '13px 18px',
              background: 'transparent',
              border: 'none',
              color: "var(--studio-ink, #202724)",
              cursor: 'pointer',
            }}
          >
            <div style={{ width: '28px', height: '28px', borderRadius: '8px', background: showAssets ? "var(--studio-surface-alt, #e4e8dc)" : "var(--studio-surface, #fbf8f1)", border: `1px solid ${showAssets ? "var(--studio-border, #d8d5c9)" : "var(--studio-border, #d8d5c9)"}`, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}><Upload size={13} color={showAssets ? "var(--studio-sage, #566954)" : "var(--studio-muted, #646c64)"} /></div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flex: 1 }}>
              <span style={{ fontSize: '0.85rem', fontWeight: '600', color: showAssets ? "var(--studio-sage, #566954)" : "var(--studio-muted, #646c64)" }}>
                Optional references & your assets
              </span>
              {(voiceSamples.length > 0 || visualDnaUrl || audioDnaUrl) && (
                <span style={{
                  fontSize: '0.65rem',
                  padding: '2px 8px',
                  borderRadius: '10px',
                  background: "var(--studio-surface-alt, #e4e8dc)",
                  color: "var(--studio-sage, #566954)",
                  fontWeight: '600'
                }}>
                  {[voiceSamples.length > 0 && 'Voice', visualDnaUrl && 'Image', audioDnaUrl && 'Audio'].filter(Boolean).join(' + ')}
                </span>
              )}
            </div>
            <div style={{ color: "var(--studio-muted, #646c64)", transition: 'transform 0.3s ease', transform: showAssets ? 'rotate(180deg)' : 'none' }}><ChevronDown size={15} /></div>
          </button>

          {showAssets && (
            <div id="song-optional-inputs" style={{
              padding: '14px 16px 16px',
              borderTop: "1px solid var(--studio-border, #d8d5c9)",
              display: 'grid',
              gridTemplateColumns: isMobile ? '1fr' : 'repeat(3, 1fr)',
              gap: '12px'
            }}>

              {/* Column 1: Voice Samples */}
              {outputFormat !== 'music' && (
              <div style={{
                padding: '16px',
                background: "var(--studio-surface-alt, #e4e8dc)",
                borderRadius: '12px',
                border: "1px solid var(--studio-border, #d8d5c9)",
                display: 'flex',
                flexDirection: 'column',
                gap: '10px'
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px' }}>
                  <Mic size={16} color="var(--studio-accent, #a34229)" />
                  <span style={{ fontSize: '0.8rem', fontWeight: '700', color: "var(--studio-ink, #202724)", textTransform: 'uppercase', letterSpacing: '0.05em' }}>Voice Samples</span>
                  <span style={{ fontSize: '0.65rem', color: "var(--studio-muted, #646c64)", marginLeft: 'auto' }}>{cloneSampleCount}/3 ready</span>
                </div>

                {savedSampleUsableForClone && (
                  <div style={{
                    display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                    padding: '8px 10px', borderRadius: '8px',
                    background: "var(--studio-surface-alt, #e4e8dc)", border: "1px solid var(--studio-border, #d8d5c9)"
                  }}>
                    <span style={{ fontSize: '0.75rem', color: "var(--studio-ink, #202724)" }}>Saved voice sample</span>
                    <span style={{ fontSize: '0.65rem', color: "var(--studio-sage, #566954)", fontWeight: 700 }}>Ready to clone</span>
                  </div>
                )}

                {!voiceSampleUrl && libraryVoiceSampleUrl && (
                  <button type="button" onClick={() => setVoiceSampleUrl(libraryVoiceSampleUrl)}
                    style={{ minHeight: 40, padding: '8px 10px', borderRadius: 8, border: '1px solid var(--studio-border)', background: 'var(--studio-surface)', color: 'var(--studio-ink)', cursor: 'pointer' }}>
                    Attach saved voice sample
                  </button>
                )}

                {clonedVoiceId && (
                  <div role="status" style={{ padding: '10px', borderRadius: '8px', background: "var(--studio-surface-alt, #e4e8dc)", border: "1px solid var(--studio-border, #d8d5c9)" }}>
                    <strong style={{ display: 'block', fontSize: '0.75rem', color: personalVoiceStatus.available ? "var(--studio-sage, #566954)" : "var(--studio-warning, #806023)" }}>{personalVoiceStatus.label}</strong>
                    <p style={{ margin: '6px 0', fontSize: '0.7rem', lineHeight: 1.5, color: "var(--studio-muted, #646c64)" }}>{personalVoiceStatus.detail}</p>
                    <button type="button" disabled={loadingElVoices} onClick={() => setVoiceCatalogRefresh(value => value + 1)}
                      style={{ border: "1px solid var(--studio-border, #d8d5c9)", borderRadius: '6px', background: 'transparent', color: "var(--studio-sage, #566954)", padding: '6px 9px', cursor: 'pointer' }}>
                      {loadingElVoices ? 'Checking voice…' : 'Recheck saved voice'}
                    </button>
                    {!personalVoiceStatus.available && voiceSource === 'personal' && (
                      <button type="button" onClick={() => {
                        setVoiceSource('studio');
                        setVoiceStyle('singer');
                        setElevenLabsVoiceId('');
                        localStorage.removeItem('studio_elevenlabs_voice_id');
                        toast.success('Studio voice selected. Generate All is ready.', { id: 'voice-studio-fallback' });
                      }}
                        style={{ marginLeft: '8px', border: 'none', borderRadius: '6px', background: "var(--studio-accent, #a34229)", color: "var(--studio-on-accent)", padding: '7px 10px', cursor: 'pointer', fontWeight: '700' }}>
                        Use Studio voice
                      </button>
                    )}
                  </div>
                )}

                {/* Uploaded sample list */}
                {voiceSamples.map((sample, idx) => (
                  <div key={idx} style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '8px 10px',
                    background: "var(--studio-surface-alt, #e4e8dc)",
                    borderRadius: '8px',
                    border: "1px solid var(--studio-border, #d8d5c9)"
                  }}>
                    <span style={{ fontSize: '0.75rem', color: "var(--studio-ink, #202724)", overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '140px' }}>
                      {sample.name}
                    </span>
                    <button
                      onClick={() => setVoiceSamples(prev => prev.filter((_, i) => i !== idx))}
                      style={{ background: 'none', border: 'none', color: "var(--studio-muted, #646c64)", cursor: 'pointer', padding: '2px' }}
                    >
                      <X size={12} />
                    </button>
                  </div>
                ))}

                {/* Add samples button */}
                {voiceSamples.length < 3 && (
                  <label style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '6px',
                    padding: '10px',
                    border: "1px dashed var(--studio-border, #d8d5c9)",
                    borderRadius: '8px',
                    color: "var(--studio-muted, #646c64)",
                    fontSize: '0.8rem',
                    cursor: 'pointer',
                    transition: 'all 0.2s',
                    background: 'transparent'
                  }}>
                    <input
                      type="file"
                      accept="audio/*"
                      multiple
                      onChange={handleUploadVoiceSamples}
                      style={{ display: 'none' }}
                    />
                    <Upload size={14} />
                    {voiceSamples.length === 0 ? 'Upload 1-3 voice recordings (15s+ each)' : 'Add more samples'}
                  </label>
                )}

                {/* Clone voice button */}
                <button
                  onClick={handleCloneVoice}
                  disabled={!canCloneVoice}
                  style={{
                    padding: '10px',
                    borderRadius: '10px',
                    border: "1px solid var(--studio-border, #d8d5c9)",
                    background: "var(--studio-surface-alt, #e4e8dc)",
                    color: !canCloneVoice ? "var(--studio-muted, #646c64)" : "var(--studio-accent, #a34229)",
                    fontSize: '0.8rem',
                    fontWeight: '700',
                    cursor: !canCloneVoice ? 'not-allowed' : 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '6px',
                    transition: 'all 0.2s',
                    opacity: !canCloneVoice && !isCloningVoice ? 0.5 : 1
                  }}
                >
                  {isCloningVoice ? <Loader2 size={14} className="spin" /> : <Sparkles size={14} />}
                  {personalVoiceCloneLabel({ isCloning: isCloningVoice, voiceId: clonedVoiceId })}
                </button>

                <label style={{ display: 'flex', alignItems: 'flex-start', gap: '8px', fontSize: '0.68rem', lineHeight: 1.4, color: "var(--studio-muted, #646c64)", cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={voiceOwnershipConfirmed}
                    onChange={(event) => setVoiceOwnershipConfirmed(event.target.checked)}
                    style={{ marginTop: '2px', accentColor: "var(--studio-accent, #a34229)" }}
                  />
                  <span>I own this voice or have explicit permission to create and use this personal voice model. Reference songs are never used as my voice.</span>
                </label>

                <p style={{ fontSize: '0.65rem', color: "var(--studio-muted, #646c64)", margin: 0, lineHeight: 1.4 }}>
                A clear recording can guide a personal voice. Saved samples are attached only when you choose them; adding a reference does not give permission to clone its singer.
                </p>
              </div>
              )}

              {/* Column 2: Artist Image */}
              <div style={{
                padding: '16px',
                background: "var(--studio-surface-alt, #e4e8dc)",
                borderRadius: '12px',
                border: "1px solid var(--studio-border, #d8d5c9)",
                display: 'flex',
                flexDirection: 'column',
                gap: '10px'
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px' }}>
                  <ImageIcon size={16} color="var(--studio-danger, #9a4033)" />
                  <span style={{ fontSize: '0.8rem', fontWeight: '700', color: "var(--studio-ink, #202724)", textTransform: 'uppercase', letterSpacing: '0.05em' }}>Artist Image</span>
                </div>

                {visualDnaUrl ? (
                  <div style={{ position: 'relative' }}>
                    <img
                      src={visualDnaUrl}
                      alt="Artist"
                      style={{
                        width: '100%',
                        height: '120px',
                        objectFit: 'cover',
                        borderRadius: '8px',
                        border: "1px solid var(--studio-border, #d8d5c9)"
                      }}
                    />
                    <button
                      onClick={() => {
                        setVisualDnaUrl(null);
                        setVideoDnaUrl(null);
                        if (storageOwner && auth.currentUser?.uid === storageOwner && db) {
                          updateDoc(doc(db, 'users', auth.currentUser.uid), { visualDnaUrl: null, videoDnaUrl: null }).catch(() => {});
                        }
                      }}
                      style={{
                        position: 'absolute',
                        top: '6px',
                        right: '6px',
                        background: "var(--studio-surface-alt, #e4e8dc)",
                        border: 'none',
                        borderRadius: '50%',
                        color: "var(--studio-ink, #202724)",
                        cursor: 'pointer',
                        padding: '4px',
                        display: 'flex'
                      }}
                    >
                      <X size={12} />
                    </button>
                  </div>
                ) : (
                  <label style={{
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '8px',
                    padding: '24px 10px',
                    border: "1px dashed var(--studio-border, #d8d5c9)",
                    borderRadius: '8px',
                    color: "var(--studio-muted, #646c64)",
                    fontSize: '0.8rem',
                    cursor: 'pointer',
                    transition: 'all 0.2s',
                    background: 'transparent',
                    flex: 1
                  }}>
                    <input
                      type="file"
                      accept="image/*"
                      onChange={handleUploadArtistImage}
                      style={{ display: 'none' }}
                    />
                    <ImageIcon size={24} color="var(--studio-danger, #9a4033)" />
                    Upload your photo
                  </label>
                )}

                <p style={{ fontSize: '0.65rem', color: "var(--studio-muted, #646c64)", margin: 0, lineHeight: 1.4 }}>
                  Your photo or image for music videos. Videos will feature you instead of AI-generated visuals.
                </p>
              </div>

              {/* Column 3: Reference Audio */}
              <div style={{
                padding: '16px',
                background: "var(--studio-surface-alt, #e4e8dc)",
                borderRadius: '12px',
                border: "1px solid var(--studio-border, #d8d5c9)",
                display: 'flex',
                flexDirection: 'column',
                gap: '10px'
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px' }}>
                  <Music size={16} color="var(--studio-sage, #566954)" />
                  <span style={{ fontSize: '0.8rem', fontWeight: '700', color: "var(--studio-ink, #202724)", textTransform: 'uppercase', letterSpacing: '0.05em' }}>Reference Audio</span>
                </div>

                {audioDnaUrl ? (
                  <div style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '10px 12px',
                    background: "var(--studio-surface-alt, #e4e8dc)",
                    borderRadius: '8px',
                    border: "1px solid var(--studio-border, #d8d5c9)"
                  }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <Music size={14} color="var(--studio-sage, #566954)" />
                      <span style={{ fontSize: '0.75rem', color: "var(--studio-sage, #566954)", fontWeight: '600' }}>Reference Active</span>
                    </div>
                    <button
                      onClick={() => setAudioDnaUrl(null)}
                      style={{ background: 'none', border: 'none', color: "var(--studio-muted, #646c64)", cursor: 'pointer', padding: '2px' }}
                    >
                      <X size={12} />
                    </button>
                  </div>
                ) : (
                  <label style={{
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '8px',
                    padding: '24px 10px',
                    border: "1px dashed var(--studio-border, #d8d5c9)",
                    borderRadius: '8px',
                    color: "var(--studio-muted, #646c64)",
                    fontSize: '0.8rem',
                    cursor: 'pointer',
                    transition: 'all 0.2s',
                    background: 'transparent',
                    flex: 1
                  }}>
                    <input
                      type="file"
                      accept="audio/*"
                      onChange={handleUploadReferenceAudio}
                      style={{ display: 'none' }}
                    />
                    <Music size={24} color="var(--studio-sage, #566954)" />
                    Upload song or vocals
                  </label>
                )}

                <p style={{ fontSize: '0.65rem', color: "var(--studio-muted, #646c64)", margin: 0, lineHeight: 1.4 }}>
                  Upload a reference song or vocals. The AI matches your style, tone, and energy.
                </p>
              </div>

            </div>
          )}
        </div>

        {/* ── PRODUCTION STEPS INDICATOR ── */}
        <div style={{
          display: 'flex',
          alignItems: isMobile ? 'flex-start' : 'center',
          gap: isMobile ? '4px' : '0',
          margin: '8px 0',
          padding: isMobile ? '10px 12px' : '11px 20px',
          background: "var(--studio-surface, #fbf8f1)",
          borderRadius: '14px',
          border: "1px solid var(--studio-border, #d8d5c9)",
          flexDirection: isMobile ? 'column' : 'row',
          justifyContent: 'center',
          overflow: 'hidden'
        }}>
          {orderedStages.map((key, index) => ({ num: index + 1, label: stageLabels[key], done: currentDelivery.ready[key], icon: stageIcons[key] })).map((step, i, arr) => {
            const isActive = !step.done && (i === 0 || arr[i - 1].done);
            return (
              <React.Fragment key={step.num}>
                <div style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                  padding: isMobile ? '4px 0' : '0',
                  opacity: step.done ? 1 : isActive ? 1 : 0.4,
                  transition: 'opacity 0.3s'
                }}>
                  <div style={{
                    width: '28px',
                    height: '28px',
                    borderRadius: '50%',
                    background: step.done ? "var(--studio-surface-alt, #e4e8dc)" : isActive ? "var(--studio-surface-alt, #e4e8dc)" : "var(--studio-surface, #fbf8f1)",
                    border: `2px solid ${step.done ? "var(--studio-border, #d8d5c9)" : isActive ? "var(--studio-border, #d8d5c9)" : "var(--studio-border, #d8d5c9)"}`,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: '0.7rem',
                    fontWeight: '800',
                    color: step.done ? "var(--studio-sage, #566954)" : isActive ? "var(--studio-sage, #566954)" : "var(--studio-muted, #646c64)",
                    flexShrink: 0
                  }}>
                    {step.done ? '✓' : step.num}
                  </div>
                  <span style={{
                    fontSize: '0.78rem',
                    fontWeight: step.done || isActive ? '700' : '500',
                    color: step.done ? "var(--studio-sage, #566954)" : isActive ? "var(--studio-sage, #566954)" : "var(--studio-muted, #646c64)",
                    whiteSpace: 'nowrap'
                  }}>
                    {step.icon} {step.label}
                  </span>
                </div>
                {i < arr.length - 1 && !isMobile && (
                  <div style={{
                    flex: 1,
                    height: '2px',
                    margin: '0 8px',
                    background: step.done ? "var(--studio-surface-alt, #e4e8dc)" : "var(--studio-surface, #fbf8f1)",
                    minWidth: '20px'
                  }} />
                )}
              </React.Fragment>
            );
          })}
        </div>

        {/* ── Stacked Accordion Generator Cards ── */}
        <div id="orchestrator-results-grid" tabIndex={-1} aria-label="Generation results" style={{ display: 'flex', flexDirection: 'column', gap: isMobile ? '8px' : '10px', touchAction: 'pan-y' }}>
          {GENERATOR_SLOTS.map(slot => {
            const isOpen = expandedSections[slot.key];
            const hasOutput = !!outputs[slot.key];
            const isLoadingSlot = !!(generatingSlots[slot.key] && selectedAgents[slot.key]);
            const hasMedia = !!(
              slot.key === 'audio' ? mediaUrls.audio :
              slot.key === 'lyrics' ? (mediaUrls.vocals || mediaUrls.lyricsVocal) :
              slot.key === 'visual' ? mediaUrls.image :
              slot.key === 'video' ? mediaUrls.video : null
            );
            const agentName = selectedAgents[slot.key] ? AGENTS.find(a => a.id === selectedAgents[slot.key])?.name : slot.title;
            const previewText = hasOutput ? outputs[slot.key]?.replace(/\n+/g, ' ')?.substring(0, 90) : null;

            return (
              <div key={slot.key} style={{
                background: hasOutput ? `${slot.color}07` : "var(--studio-surface, #fbf8f1)",
                borderRadius: '14px',
                border: `1px solid ${hasOutput ? slot.color + '30' : isLoadingSlot ? slot.color + '22' : "var(--studio-border, #d8d5c9)"}`,
                overflow: 'hidden',
                transition: 'border-color 0.3s ease, background 0.3s ease',
                boxShadow: hasOutput ? 'none' : 'none'
              }}>
                {/* Accordion Header — always visible */}
                <button
                  onClick={() => toggleSection(slot.key)}
                  style={{
                    width: '100%',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '12px',
                    padding: '13px 18px',
                    background: 'transparent',
                    border: 'none',
                    cursor: 'pointer',
                    color: "var(--studio-ink, #202724)",
                    textAlign: 'left',
                    WebkitTapHighlightColor: 'transparent',
                    touchAction: 'manipulation'
                  }}
                >
                  {/* Icon */}
                  <div style={{
                    width: '32px',
                    height: '32px',
                    borderRadius: '9px',
                    background: hasOutput ? `${slot.color}20` : "var(--studio-surface, #fbf8f1)",
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: hasOutput ? 'var(--studio-sage, #566954)' : "var(--studio-muted, #646c64)",
                    flexShrink: 0,
                    border: `1px solid ${hasOutput ? slot.color + '35' : "var(--studio-border, #d8d5c9)"}`,
                    transition: 'all 0.25s ease'
                  }}>
                    {React.createElement(slot.icon, { size: 15 })}
                  </div>

                  {/* Title + preview */}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                      <span style={{ fontSize: '0.88rem', fontWeight: '700', color: hasOutput ? "var(--studio-ink, #202724)" : "var(--studio-muted, #646c64)" }}>
                        {agentName}
                      </span>
                      {/* Status badge */}
                      {isLoadingSlot ? (
                        <span style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '0.62rem', fontWeight: '700', color: 'var(--studio-sage, #566954)', background: 'var(--studio-surface-alt, #e4e8dc)', padding: '2px 8px', borderRadius: '20px', border: '1px solid var(--studio-border, #d8d5c9)' }}>
                          <Loader2 size={9} className="spin" /> Generating...
                        </span>
                      ) : hasOutput ? (
                        <span style={{ fontSize: '0.62rem', fontWeight: '700', color: "var(--studio-sage, #566954)", background: "var(--studio-surface-alt, #e4e8dc)", padding: '2px 8px', borderRadius: '20px', border: "1px solid var(--studio-border, #d8d5c9)", display: 'flex', alignItems: 'center', gap: '3px' }}>
                          <CheckCircle2 size={9} /> {hasMedia ? 'Done + Media' : 'Generated'}
                        </span>
                      ) : (
                        <span style={{ fontSize: '0.62rem', color: "var(--studio-muted, #646c64)", background: "var(--studio-surface, #fbf8f1)", padding: '2px 8px', borderRadius: '20px', border: "1px solid var(--studio-border, #d8d5c9)" }}>
                          {slot.subtitle}
                        </span>
                      )}
                      {arGrades[slot.key] && (
                        <span style={{ fontSize: '0.6rem', fontWeight: '800', color: "var(--studio-warning, #806023)", background: "var(--studio-accent-soft, #f0ded2)", padding: '2px 6px', borderRadius: '20px' }}>
                          A&R {arGrades[slot.key].overallScore}/5
                        </span>
                      )}
                    </div>
                    {/* Content preview when collapsed */}
                    {!isOpen && previewText && (
                      <p style={{ margin: '3px 0 0', fontSize: '0.72rem', color: "var(--studio-muted, #646c64)", overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '100%' }}>
                        {previewText}{outputs[slot.key]?.length > 90 ? '…' : ''}
                      </p>
                    )}
                  </div>

                  {/* Chevron */}
                  <div style={{ color: "var(--studio-muted, #646c64)", flexShrink: 0, transition: 'transform 0.3s ease', transform: isOpen ? 'rotate(180deg)' : 'rotate(0deg)' }}>
                    <ChevronDown size={15} />
                  </div>
                </button>

                {/* Expanded Card Content */}
                {isOpen && (
                  <div style={{ borderTop: `1px solid ${slot.color}18` }}>
                    <GeneratorCard
                      slot={slot.key}
                      agentId={selectedAgents[slot.key]}
                      icon={slot.icon}
                      title={agentName}
                      subtitle={slot.subtitle}
                      color={slot.color}
                      output={outputs[slot.key]}
                      isLoading={isLoadingSlot}
                      mediaType={slot.mediaType}
                      mediaUrl={
                        slot.key === 'audio' ? mediaUrls.audio :
                        slot.key === 'lyrics' ? (mediaUrls.vocals || mediaUrls.lyricsVocal) :
                        slot.key === 'visual' ? mediaUrls.image :
                        slot.key === 'video' ? mediaUrls.video : null
                      }
                      arGrade={arGrades[slot.key]}
                      isGradingAr={gradingSlots[slot.key]}
                      onGradeAr={() => gradeGeneration(slot.key, outputs[slot.key], songIdea)}
                      onGenerateMedia={
                        slot.key === 'audio' ? handleGenerateAudio :
                        slot.key === 'lyrics' ? handleGenerateVocals :
                        slot.key === 'visual' ? handleGenerateImage :
                        slot.key === 'video' ? handleGenerateVideo : null
                      }
                      isGeneratingMedia={
                        slot.key === 'audio' ? generatingMedia.audio :
                        slot.key === 'lyrics' ? generatingMedia.vocals :
                        slot.key === 'visual' ? generatingMedia.image :
                        slot.key === 'video' ? generatingMedia.video : false
                      }
                      onRegenerate={() => handleRegenerate(slot.key)}
                      onEdit={(text) => handleEdit(slot.key, text)}
                      onDelete={() => handleDelete(slot.key)}
                      onDownload={() => handleDownload(slot.key)}
                      onSpeak={() => speakText(outputs[slot.key], slot.key)}
                      isSpeaking={speakingSlot === slot.key}
                      enableSpeechPreview={outputFormat !== 'music'}
                      onMaximize={() => { setShowPreviewModal(false); setMaximizedSlot(slot.key); }}
                      onUploadDna={
                        slot.key === 'visual' ? (e) => handleUploadDna('visual', e) :
                        slot.key === 'audio' ? (e) => handleUploadDna('audio', e) :
                        slot.key === 'video' ? (e) => handleUploadDna('video', e) :
                        slot.key === 'lyrics' ? (e) => handleUploadDna('lyrics', e) : null
                      }
                      dnaUrl={
                        slot.key === 'visual' ? visualDnaUrl :
                        slot.key === 'audio' ? audioDnaUrl :
                        slot.key === 'video' ? videoDnaUrl :
                        slot.key === 'lyrics' ? lyricsDnaUrl : null
                      }
                      isUploadingDna={isUploadingDna[slot.key]}
                      provider={generationProviders[slot.key] || null}
                      onClearDna={() => {
                        const clearFields = {};
                        if (slot.key === 'visual') { setVisualDnaUrl(null); clearFields.visualDnaUrl = null; }
                        if (slot.key === 'audio') { setAudioDnaUrl(null); clearFields.audioDnaUrl = null; }
                        if (slot.key === 'video') { setVideoDnaUrl(null); clearFields.videoDnaUrl = null; }
                        if (slot.key === 'lyrics') { setLyricsDnaUrl(null); clearFields.lyricsDnaUrl = null; }
                        if (storageOwner && auth.currentUser?.uid === storageOwner && db && Object.keys(clearFields).length) {
                          updateDoc(doc(db, 'users', auth.currentUser.uid), clearFields).catch(() => toast.error('Style reference may reappear — check your connection', { duration: 3000 }));
                        }
                      }}
                      onSetAsDna={slot.key === 'visual' && mediaUrls.image ? handleSetImageAsDna : null}
                      onEditCover={slot.key === 'visual' && mediaUrls.image ? () => setShowCoverEditor(true) : null}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* ═══════════════════════════════════════════════════════════════════
            PRODUCTION CONTROL HUB — collapsible accordion
            ═══════════════════════════════════════════════════════════════════ */}
        {/* Collapsible header for Production Hub */}
        <div style={{ marginTop: '8px', borderRadius: '14px', overflow: 'hidden', border: expandedSections.productionHub ? "1px solid var(--studio-border, #d8d5c9)" : "1px solid var(--studio-border, #d8d5c9)", background: expandedSections.productionHub ? "var(--studio-surface-alt, #e4e8dc)" : "var(--studio-surface, #fbf8f1)", boxShadow: expandedSections.productionHub ? "none" : 'none' }}>
          <button
            onClick={() => toggleSection('productionHub')}
            style={{
              width: '100%', display: 'flex', alignItems: 'center', gap: '12px',
              padding: '13px 18px',
              background: 'transparent',
              border: 'none', cursor: 'pointer', color: "var(--studio-ink, #202724)", textAlign: 'left',
              WebkitTapHighlightColor: 'transparent'
            }}
          >
            <div style={{ width: '32px', height: '32px', borderRadius: '9px', background: expandedSections.productionHub ? "var(--studio-surface-alt, #e4e8dc)" : "var(--studio-surface, #fbf8f1)", display: 'flex', alignItems: 'center', justifyContent: 'center', color: expandedSections.productionHub ? "var(--studio-sage, #566954)" : "var(--studio-muted, #646c64)", border: `1px solid ${expandedSections.productionHub ? "var(--studio-border, #d8d5c9)" : "var(--studio-border, #d8d5c9)"}`, flexShrink: 0 }}>
              <Zap size={15} />
            </div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span style={{ fontSize: '0.88rem', fontWeight: '700', color: expandedSections.productionHub ? "var(--studio-sage, #566954)" : "var(--studio-muted, #646c64)" }}>Production Control Hub</span>
                {Object.values(outputs).some(Boolean) && (
                  <span style={{ fontSize: '0.62rem', fontWeight: '700', color: "var(--studio-sage, #566954)", background: "var(--studio-surface-alt, #e4e8dc)", padding: '2px 8px', borderRadius: '20px', border: "1px solid var(--studio-border, #d8d5c9)" }}>
                    {currentDelivery.completed}/{currentDelivery.selected.length} selected ready
                  </span>
                )}
              </div>
              <p style={{ margin: '2px 0 0', fontSize: '0.72rem', color: "var(--studio-muted, #646c64)" }}>Final mix, distribution, mastering &amp; export</p>
            </div>
            <div style={{ color: "var(--studio-muted, #646c64)", flexShrink: 0, transition: 'transform 0.3s ease', transform: expandedSections.productionHub ? 'rotate(180deg)' : 'rotate(0deg)' }}>
              <ChevronDown size={15} />
            </div>
          </button>
          {expandedSections.productionHub && (
            <ProductionControlHub
              audioReview={audioReview}
              includeVocals={!quickMode || quickOutcome !== 'song-draft'}
              renderedMixSignature={renderedMixSignature}
              outputs={outputs}
              mediaUrls={mediaUrls}
              selectedAgents={selectedAgents}
              songIdea={songIdea}
              finalMixPreview={finalMixPreview}
              creatingFinalMix={creatingFinalMix}
              musicVideoUrl={musicVideoUrl}
              generatingMusicVideo={generatingMusicVideo}
              handleGenerateProfessionalMusicVideo={handleGenerateProfessionalMusicVideo}
              handleCreateFinalMix={handleCreateFinalMix}
              handleCreateProject={handleCreateProject}
              isMobile={isMobile}
              orchestratorBpm={projectBpm}
              mixVocalVolume={mixVocalVolume}
              mixBeatVolume={mixBeatVolume}
              setMixVocalVolume={setMixVocalVolume}
              setMixBeatVolume={setMixBeatVolume}
              mixPreset={mixPreset}
              setMixPreset={setMixPreset}
              handleDistributeToSoundCloud={handleDistributeToSoundCloud}
              handleCreateShareLink={handleCreateShareLink}
              handleDownloadMasterMix={handleDownloadMasterMix}
              handleDownloadStemsPack={handleDownloadStemsPack}
              distributing={distributing}
              shareLink={shareLink}
              soundcloudEnabled={backendFeatures.soundcloud}
              creatorMode={creatorMode}
              muxRetryParams={muxRetryParams}
              autoMuxVideoWithAudio={autoMuxVideoWithAudio}
              getHeaders={getHeaders}
              visualDnaUrl={visualDnaUrl}
              videoDnaUrl={videoDnaUrl}
            />
          )}
        </div>
    </div>

      {/* Maximized Card Modal */}
      {maximizedSlot && GENERATOR_SLOTS.find(s => s.key === maximizedSlot) && (
        <div className="studio-maximized-output"
          style={{
            position: 'fixed',
            inset: 0,
            background: "var(--studio-surface, #fbf8f1)",
            display: 'flex',
            alignItems: isMobile ? 'flex-start' : 'center',
            justifyContent: 'center',
            zIndex: 10001,
            padding: isMobile ? '4px' : '20px',
            overflowY: 'auto'
          }}
          onClick={() => setMaximizedSlot(null)}
        >
          <div 
            style={{
              background: "var(--studio-surface, #fbf8f1)",
              borderRadius: isMobile ? '12px' : '24px',
              border: "1px solid var(--studio-border, #d8d5c9)",
              width: '100%',
              maxWidth: isMobile ? '100%' : 'min(1280px, 95vw)',
              maxHeight: isMobile ? '100dvh' : '92vh',
              overflow: 'auto',
              display: 'flex',
              flexDirection: 'column',
              marginTop: isMobile ? '2px' : '0'
            }}
            onClick={e => e.stopPropagation()}
          >
            {/* Close Button */}
            <div style={{
              padding: isMobile ? '12px 16px' : '16px 24px',
              borderBottom: "1px solid var(--studio-border, #d8d5c9)",
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              position: 'sticky',
              top: 0,
              background: "var(--studio-surface, #fbf8f1)",
              backdropFilter: 'blur(10px)',
              zIndex: 10
            }}>
              <h3 style={{ margin: 0, fontSize: isMobile ? '1rem' : '1.2rem', fontWeight: '700' }}>
                {GENERATOR_SLOTS.find(s => s.key === maximizedSlot)?.title}
              </h3>
              <button
                onClick={() => setMaximizedSlot(null)}
                style={{
                  background: "var(--studio-accent-soft, #f0ded2)",
                  border: "1px solid var(--studio-border, #d8d5c9)",
                  borderRadius: '10px',
                  padding: isMobile ? '6px 10px' : '10px 16px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '8px',
                  cursor: 'pointer',
                  color: "var(--studio-danger, #9a4033)",
                  fontWeight: '600',
                  fontSize: isMobile ? '0.8rem' : '0.9rem',
                  transition: 'all 0.2s',
                  minWidth: '36px',
                  minHeight: '36px'
                }}
              >
                <X size={16} />
                {!isMobile && 'Close'}
              </button>
            </div>

            {/* Maximized Card Content */}
            <div className="studio-maximized-output-body" style={{
              padding: isMobile ? '8px' : '24px',
              flex: 1,
              overflowY: 'auto',
              minHeight: 0
            }}>
              {(() => {
                const slot = GENERATOR_SLOTS.find(s => s.key === maximizedSlot);
                return (
                  <GeneratorCard
                    key={`max-${slot.key}`}
                    slot={slot.key}
                    agentId={selectedAgents[slot.key]}
                    icon={slot.icon}
                    title={slot.title}
                    subtitle={slot.subtitle}
                    color={slot.color}
                    output={outputs[slot.key]}
                    isLoading={generatingSlots[slot.key] && selectedAgents[slot.key]}
                    mediaType={slot.mediaType}
                    isMaximized={true}
                    mediaUrl={
                      slot.key === 'audio' ? mediaUrls.audio :
                      slot.key === 'lyrics' ? (mediaUrls.vocals || mediaUrls.lyricsVocal) :
                      slot.key === 'visual' ? mediaUrls.image :
                      slot.key === 'video' ? mediaUrls.video : null
                    }
                    arGrade={arGrades[slot.key]}
                    isGradingAr={gradingSlots[slot.key]}
                    onGradeAr={() => gradeGeneration(slot.key, outputs[slot.key], songIdea)}
                    onGenerateMedia={
                      slot.key === 'audio' ? handleGenerateAudio :
                      slot.key === 'lyrics' ? handleGenerateVocals :
                      slot.key === 'visual' ? handleGenerateImage :
                      slot.key === 'video' ? handleGenerateVideo : null
                    }
                    isGeneratingMedia={
                      slot.key === 'audio' ? generatingMedia.audio :
                      slot.key === 'lyrics' ? generatingMedia.vocals :
                      slot.key === 'visual' ? generatingMedia.image :
                      slot.key === 'video' ? generatingMedia.video : false
                    }
                    onRegenerate={() => handleRegenerate(slot.key)}
                    onEdit={(text) => handleEdit(slot.key, text)}
                    onDelete={() => handleDelete(slot.key)}
                    onDownload={() => handleDownload(slot.key)}
                    onSpeak={() => speakText(outputs[slot.key], slot.key)}
                    isSpeaking={speakingSlot === slot.key}
                    enableSpeechPreview={outputFormat !== 'music'}
                    onUploadDna={
                      slot.key === 'visual' ? (e) => handleUploadDna('visual', e) :
                      slot.key === 'audio' ? (e) => handleUploadDna('audio', e) :
                      slot.key === 'video' ? (e) => handleUploadDna('video', e) :
                      slot.key === 'lyrics' ? (e) => handleUploadDna('lyrics', e) : null
                    }
                    dnaUrl={
                      slot.key === 'visual' ? visualDnaUrl :
                      slot.key === 'audio' ? audioDnaUrl :
                      slot.key === 'video' ? videoDnaUrl :
                      slot.key === 'lyrics' ? lyricsDnaUrl : null
                    }
                    isUploadingDna={isUploadingDna[slot.key]}
                    provider={generationProviders[slot.key] || null}
                    onClearDna={() => {
                      const clearFields = {};
                      if (slot.key === 'visual') { setVisualDnaUrl(null); clearFields.visualDnaUrl = null; }
                      if (slot.key === 'audio') { setAudioDnaUrl(null); clearFields.audioDnaUrl = null; }
                      if (slot.key === 'video') { setVideoDnaUrl(null); clearFields.videoDnaUrl = null; }
                      if (slot.key === 'lyrics') { setLyricsDnaUrl(null); clearFields.lyricsDnaUrl = null; }
                      if (storageOwner && auth.currentUser?.uid === storageOwner && db && Object.keys(clearFields).length) {
                        updateDoc(doc(db, 'users', auth.currentUser.uid), clearFields).catch(() => toast.error('Style reference may reappear — check your connection', { duration: 3000 }));
                      }
                    }}
                    onSetAsDna={slot.key === 'visual' && mediaUrls.image ? handleSetImageAsDna : null}
                    onEditCover={slot.key === 'visual' && mediaUrls.image ? () => setShowCoverEditor(true) : null}
                  />
                );
              })()}
            </div>

            {/* Bottom Close Button - More Visible */}
            <div style={{
              padding: isMobile ? '8px' : '16px 24px',
              borderTop: "1px solid var(--studio-border, #d8d5c9)",
              display: 'flex',
              justifyContent: 'center',
              background: "var(--studio-surface-alt, #e4e8dc)",
              position: 'sticky',
              bottom: 0,
              zIndex: 5,
              flexShrink: 0
            }}>
              <button
                onClick={() => setMaximizedSlot(null)}
                style={{
                  background: "linear-gradient(135deg, var(--studio-surface, #fbf8f1), var(--studio-accent-soft, #f0ded2))",
                  border: "1px solid var(--studio-border, #d8d5c9)",
                  borderRadius: '12px',
                  padding: isMobile ? '10px 20px' : '14px 32px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '10px',
                  cursor: 'pointer',
                  color: "var(--studio-danger, #9a4033)",
                  fontWeight: '700',
                  fontSize: isMobile ? '0.9rem' : '1rem',
                  transition: 'all 0.2s',
                  boxShadow: "none"
                }}
              >
                <X size={20} />
                {isMobile ? 'Close' : 'Close Preview'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Footer Actions */}
      {(isGenerating || Object.values(outputs).some(Boolean) || Object.values(mediaUrls).some(Boolean)) && (
        <StudioOutputActions
          audioReview={audioReview}
          includeVocals={!quickMode || quickOutcome !== 'song-draft'}
          outputs={outputs}
          mediaUrls={mediaUrls}
          selectedAgents={selectedAgents}
          isMobile={isMobile}
          onViewResults={viewResults}
          onExport={handleExportAll}
          onStems={handleDownloadStemsPack}
          onSave={() => { setMaximizedSlot(null); setShowPreviewModal(false); setShowCreateProject(true); }}
        />
      )}

      {/* Create Project Modal */}
      {showCreateProject && (
        <div 
          role="dialog"
          aria-modal="true"
          aria-label="Save to project"
          style={{
            position: 'fixed',
            inset: 0,
            background: "var(--studio-surface, #fbf8f1)",
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 10004
          }}
          onClick={() => setShowCreateProject(false)}
        >
          <div 
            style={{
              background: 'var(--bg-card)',
              borderRadius: '24px',
              padding: '28px',
              maxWidth: '420px',
              width: '90%',
              border: "1px solid var(--studio-border, #d8d5c9)"
            }}
            onClick={e => e.stopPropagation()}
          >
            <h3 style={{ margin: '0 0 20px', fontSize: '1.3rem', fontWeight: '700' }}>
              Save to Project
            </h3>
            <input
              type="text"
              value={projectName}
              onChange={(e) => setProjectName(e.target.value)}
              placeholder={songIdea || "Project name..."}
              style={{
                width: '100%',
                padding: '14px 18px',
                borderRadius: '12px',
                background: "var(--studio-surface-alt, #e4e8dc)",
                border: "1px solid var(--studio-border, #d8d5c9)",
                color: "var(--studio-ink, #202724)",
                fontSize: '1rem',
                marginBottom: '20px',
                outline: 'none'
              }}
            />
            <div style={{ display: 'flex', gap: '12px' }}>
              <button
                onClick={() => setShowCreateProject(false)}
                className="btn-pill glass"
                style={{ flex: 1, padding: '14px' }}
              >
                Cancel
              </button>
              <button
                onClick={handleCreateProject}
                className="btn-pill primary"
                disabled={isSavingProject}
                style={{ flex: 1, padding: '14px', fontWeight: '700' }}
              >
                {isSavingProject ? 'Saving…' : 'Save Project'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Save Confirmation Dialog */}
      {showSaveConfirm && (
        <div role="dialog" aria-modal="true" aria-label="Save confirmation" style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          background: "var(--studio-surface, #fbf8f1)",
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 10005,
          padding: '20px'
        }} onClick={(e) => { if (e.target === e.currentTarget) setShowSaveConfirm(false); }}>
          <div style={{
            background: "var(--studio-surface, #fbf8f1)",
            borderRadius: '20px',
            padding: '32px',
            border: "1px solid var(--studio-border, #d8d5c9)",
            maxWidth: '450px',
            width: '100%',
            textAlign: 'center',
            boxShadow: "none"
          }}>
            <div style={{
              width: '64px',
              height: '64px',
              borderRadius: '50%',
              background: "var(--studio-surface-alt, #e4e8dc)",
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              margin: '0 auto 20px'
            }}>
              <FolderPlus size={32} color="var(--studio-sage, #566954)" />
            </div>
            <h2 style={{
              margin: '0 0 12px',
              fontSize: '1.4rem',
              fontWeight: '700',
              color: "var(--studio-ink, #202724)"
            }}>
              Project Saved! 🎉
            </h2>
            <p style={{
              margin: '0 0 24px',
              color: "var(--studio-muted, #646c64)",
              fontSize: '0.95rem',
              lineHeight: '1.5'
            }}>
              Your project "{projectName || songIdea || 'Untitled'}" has been saved with {Object.values(outputs).filter(Boolean).length} assets.
            </p>
            
            {/* Asset quick list */}
            <div style={{ 
              background: "var(--studio-surface-alt, #e4e8dc)",
              borderRadius: '12px', 
              padding: '12px', 
              marginBottom: '24px',
              textAlign: 'left'
            }}>
               <div style={{ fontSize: '0.75rem', color: "var(--studio-muted, #646c64)", fontWeight: '700', textTransform: 'uppercase', marginBottom: '10px' }}>Generated Content</div>
               {Object.entries(outputs).filter(([_, val]) => val !== null).map(([key, _]) => {
                 const slot = GENERATOR_SLOTS.find(s => s.key === key);
                 return (
                   <div key={key} style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '6px', fontSize: '0.85rem', color: "var(--studio-ink, #202724)" }}>
                     <div style={{ width: '8px', height: '8px', borderRadius: '50%', background: slot?.color || "var(--studio-surface-alt, #e4e8dc)" }} />
                     {slot?.title || key}
                   </div>
                 );
               })}
            </div>
            
            <div style={{ display: 'flex', gap: '12px' }}>
              <button
                onClick={() => {
                  setShowSaveConfirm(false);
                  if (onGoToHub) {
                    onGoToHub();
                  } else {
                    onClose?.();
                  }
                }}
                className="btn-pill glass"
                style={{
                  flex: 1,
                  padding: '14px',
                  fontWeight: '600'
                }}
              >
                Go to Hub
              </button>
              <button
                onClick={() => {
                  setShowSaveConfirm(false);
                  setMaximizedSlot(null);
                  setShowPreviewModal(true);
                }}
                className="btn-pill primary"
                style={{
                  flex: 1,
                  padding: '14px',
                  fontWeight: '700',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '8px'
                }}
              >
                <Eye size={18} />
                Preview
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Vocal Fullscreen Modal (React-managed, replaces innerHTML injection) */}
      {showVocalFullscreen && vocalPlaybackSrc && (
        <div 
          role="dialog"
          aria-modal="true"
          aria-label="Vocal Audio Player"
          style={{
            position: 'fixed', top: 0, left: 0, right: 0, bottom: 0,
            background: "var(--studio-surface, #fbf8f1)", zIndex: 10002,
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            padding: '20px'
          }}
          onClick={() => setShowVocalFullscreen(false)}
        >
          <div 
            style={{
              background: "var(--studio-surface, #fbf8f1)", borderRadius: '20px',
              padding: '24px', maxWidth: '500px', width: '100%',
              border: "1px solid var(--studio-border, #d8d5c9)"
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
              <div style={{ fontWeight: 700, color: "var(--studio-sage, #566954)" }}>🎧 Vocal Audio Player</div>
              <button onClick={() => setShowVocalFullscreen(false)} style={{ background: 'none', border: 'none', color: "var(--studio-ink, #202724)", cursor: 'pointer' }} aria-label="Close vocal player">
                <X size={20} />
              </button>
            </div>
            <VocalTakePlayer key={vocalPlaybackSrc} src={vocalPlaybackSrc} label="Play generated vocal in full screen" autoPlay />
            <div style={{ marginTop: '16px', fontSize: '0.85rem', color: "var(--studio-muted, #646c64)" }}>
              Voice Style: <strong>{voiceStyle}</strong>
            </div>
          </div>
        </div>
      )}

      {/* Delete Voice Confirmation Dialog (replaces window.confirm) */}
      {deleteVoiceTarget && (
        <div 
          role="dialog"
          aria-modal="true"
          aria-label="Confirm voice deletion"
          style={{
            position: 'fixed', top: 0, left: 0, right: 0, bottom: 0,
            background: "var(--studio-surface, #fbf8f1)", zIndex: 10003,
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            padding: '20px'
          }}
          onClick={() => setDeleteVoiceTarget(null)}
        >
          <div 
            style={{
              background: "var(--studio-surface, #fbf8f1)", borderRadius: '16px',
              padding: '24px', maxWidth: '380px', width: '100%',
              border: "1px solid var(--studio-border, #d8d5c9)"
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <h3 style={{ margin: '0 0 8px', fontSize: '1.1rem' }}>Remove Saved Voice Entry</h3>
            <p style={{ margin: '0 0 20px', color: "var(--studio-muted, #646c64)", fontSize: '0.9rem' }}>
              Remove <strong>{deleteVoiceTarget.name || 'this voice'}</strong> from this saved library? This removes the entry only, not the uploaded file or a provider voice clone.
            </p>
            <div style={{ display: 'flex', gap: '10px' }}>
              <button
                onClick={() => setDeleteVoiceTarget(null)}
                style={{
                  flex: 1, padding: '12px', borderRadius: '10px',
                  background: "var(--studio-surface, #fbf8f1)", border: 'none',
                  color: "var(--studio-ink, #202724)", fontWeight: 600, cursor: 'pointer'
                }}
              >
                Cancel
              </button>
              <button
                onClick={async () => {
                  try {
                    if (!storageOwner || auth.currentUser?.uid !== storageOwner) throw new Error('Your account changed. Reopen your voice library.');
                    await deleteDoc(doc(db, 'users', auth.currentUser?.uid, 'voices', deleteVoiceTarget.id));
                    setSavedVoices(prev => prev.filter(v => v.id !== deleteVoiceTarget.id));
                    if (voiceSampleUrl === deleteVoiceTarget.url) {
                      setVoiceSampleUrl(null);
                      setVoiceStyle('rapper');
                    }
                    toast.success('Saved voice entry removed. Uploaded files and provider clones are unchanged.');
                  } catch (err) {
                    console.error('[DeleteVoice] Error:', err);
                    toast.error('Failed to delete voice');
                  }
                  setDeleteVoiceTarget(null);
                }}
                style={{
                  flex: 1, padding: '12px', borderRadius: '10px',
                  background: "var(--studio-accent-soft, #f0ded2)", border: "1px solid var(--studio-border, #d8d5c9)",
                  color: "var(--studio-danger, #9a4033)", fontWeight: 600, cursor: 'pointer'
                }}
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Exit Confirmation Dialog - Save Before Leaving */}

      {/* Project Switcher Modal */}
      {showProjectSwitcher && (
        <div role="dialog" aria-modal="true" aria-label="Switch project" style={{
          position: 'fixed',
          top: 0, left: 0, right: 0, bottom: 0,
          background: "var(--studio-surface, #fbf8f1)",
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 10006,
          padding: '20px'
        }} onClick={(e) => { if (e.target === e.currentTarget) setShowProjectSwitcher(false); }}>
          <div style={{
            background: "var(--studio-surface, #fbf8f1)",
            borderRadius: '20px',
            padding: isMobile ? '20px' : '32px',
            border: "1px solid var(--studio-border, #d8d5c9)",
            maxWidth: '500px',
            width: '100%',
            maxHeight: '80vh',
            display: 'flex',
            flexDirection: 'column',
            boxShadow: "none"
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
              <h2 style={{ margin: 0, fontSize: '1.2rem', fontWeight: '700', color: "var(--studio-ink, #202724)" }}>
                Switch Project
              </h2>
              <button
                onClick={() => setShowProjectSwitcher(false)}
                style={{
                  background: "var(--studio-surface, #fbf8f1)",
                  border: 'none',
                  borderRadius: '8px',
                  width: '32px', height: '32px',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  cursor: 'pointer', color: "var(--studio-ink, #202724)"
                }}
              >
                <X size={16} />
              </button>
            </div>

            {/* New Project option */}
            <button
              disabled={generatingMedia.vocals || isSavingProject}
              onClick={() => {
                if (vocalCreationInFlightRef.current) return;
                setShowProjectSwitcher(false);
                if (hasUnsavedContent()) {
                  exitIntentRef.current = 'fresh';
                  setShowExitConfirm(true);
                } else {
                  void startFreshProject();
                }
              }}
              style={{
                width: '100%',
                padding: '14px 16px',
                borderRadius: '12px',
                background: "linear-gradient(135deg, var(--studio-surface, #fbf8f1), var(--studio-accent-soft, #f0ded2))",
                border: "1px solid var(--studio-border, #d8d5c9)",
                color: "var(--studio-ink, #202724)",
                fontWeight: '600',
                fontSize: '0.9rem',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '10px',
                marginBottom: '12px',
                textAlign: 'left'
              }}
            >
              <Sparkles size={18} color="var(--studio-sage, #566954)" />
              Start New Project
              <span style={{ marginLeft: 'auto', fontSize: '0.7rem', color: "var(--studio-muted, #646c64)" }}>Fresh start</span>
            </button>

            {/* Projects list */}
            <div style={{
              overflowY: 'auto',
              flex: 1,
              display: 'flex',
              flexDirection: 'column',
              gap: '6px',
              paddingRight: '4px'
            }}>
              {projects.filter(p => p && p.id).length === 0 ? (
                <p style={{ color: "var(--studio-muted, #646c64)", fontSize: '0.85rem', textAlign: 'center', padding: '20px' }}>
                  No saved projects yet. Create your first song above!
                </p>
              ) : (
                projects.filter(p => p && p.id).slice(0, 20).map(project => (
                  <button
                    key={project.id}
                    disabled={isGenerating || generatingMedia.vocals || isSavingProject}
                    onClick={async () => {
                      if (vocalCreationInFlightRef.current) return;
                      if (project.id === existingProject?.id) return; // Already active
                      if (hasUnsavedContent()) {
                        if (!await handleCreateProject()) return;
                      }
                      setShowProjectSwitcher(false);
                      onSwitchProject?.(project);
                    }}
                    style={{
                      width: '100%',
                      padding: '12px 14px',
                      borderRadius: '10px',
                      background: project.id === existingProject?.id 
                        ? "var(--studio-surface-alt, #e4e8dc)"
                        : "var(--studio-surface, #fbf8f1)",
                      border: project.id === existingProject?.id
                        ? "1px solid var(--studio-border, #d8d5c9)"
                        : "1px solid var(--studio-border, #d8d5c9)",
                      color: "var(--studio-ink, #202724)",
                      cursor: project.id === existingProject?.id ? 'default' : 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '12px',
                      textAlign: 'left',
                      transition: 'all 0.15s',
                      opacity: project.id === existingProject?.id ? 0.7 : 1
                    }}
                  >
                    {/* Project cover/icon */}
                    <div style={{
                      width: '36px', height: '36px',
                      borderRadius: '8px',
                      background: project.coverImage 
                        ? `url(${project.coverImage}) center/cover` 
                        : "linear-gradient(135deg, var(--studio-surface, #fbf8f1), var(--studio-accent-soft, #f0ded2))",
                      flexShrink: 0,
                      display: 'flex', alignItems: 'center', justifyContent: 'center'
                    }}>
                      {!project.coverImage && <Music size={16} color="var(--studio-ink, #202724)" />}
                    </div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{
                        fontWeight: '600',
                        fontSize: '0.85rem',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap'
                      }}>
                        {project.name || 'Untitled'}
                      </div>
                      <div style={{ fontSize: '0.7rem', color: "var(--studio-muted, #646c64)" }}>
                        {project.assets?.length || 0} assets • {project.style || project.category || ''}
                      </div>
                    </div>
                    {project.id === existingProject?.id && (
                      <span style={{
                        fontSize: '0.6rem',
                        color: "var(--studio-sage, #566954)",
                        fontWeight: '700',
                        background: "var(--studio-surface-alt, #e4e8dc)",
                        padding: '2px 6px',
                        borderRadius: '4px',
                        flexShrink: 0
                      }}>
                        ACTIVE
                      </span>
                    )}
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {showExitConfirm && (
        <div role="dialog" aria-modal="true" aria-label="Exit confirmation" style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          background: "var(--studio-surface, #fbf8f1)",
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 10006,
          padding: '20px'
        }} onClick={(e) => { if (e.target === e.currentTarget) setShowExitConfirm(false); }}>
          <div style={{
            background: "var(--studio-surface, #fbf8f1)",
            borderRadius: '20px',
            padding: '32px',
            border: "1px solid var(--studio-border, #d8d5c9)",
            maxWidth: '450px',
            width: '100%',
            textAlign: 'center',
            boxShadow: "none"
          }}>
            <div style={{
              width: '64px',
              height: '64px',
              borderRadius: '50%',
              background: "var(--studio-accent-soft, #f0ded2)",
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              margin: '0 auto 20px'
            }}>
              <FolderPlus size={32} color="var(--studio-warning, #806023)" />
            </div>
            <h2 style={{
              margin: '0 0 12px',
              fontSize: '1.4rem',
              fontWeight: '700',
              color: "var(--studio-ink, #202724)"
            }}>
              Save Your Work?
            </h2>
            <p style={{
              margin: '0 0 24px',
              color: "var(--studio-muted, #646c64)",
              fontSize: '0.95rem',
              lineHeight: '1.5'
            }}>
              {unsavedAlternateVocal ? 'Your alternate vocal take still needs to be saved before you leave.'
                : 'You have unsaved changes. Would you like to save before leaving?'}
            </p>
            
            <div style={{ display: 'flex', gap: '12px', flexDirection: 'column' }}>
              <button
                onClick={() => {
                  setShowExitConfirm(false);
                  setMaximizedSlot(null);
                  setShowPreviewModal(false);
                  setShowCreateProject(true);
                }}
                className="btn-pill primary"
                style={{
                  width: '100%',
                  padding: '12px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '8px'
                }}
              >
                <FolderPlus size={18} />
                Save Project
              </button>
              <div style={{ display: 'flex', gap: '12px', flexDirection: isMobile ? 'column-reverse' : 'row' }}>
                <button
                  onClick={() => {
                    exitIntentRef.current = 'close';
                    setShowExitConfirm(false);
                  }}
                  className="btn-pill glass"
                  style={{
                    flex: 1,
                    padding: '12px'
                  }}
                >
                  Cancel
                </button>
                <button
                  onClick={() => {
                    setShowExitConfirm(false);
                    const intent = exitIntentRef.current;
                    exitIntentRef.current = 'close';
                    if (intent === 'fresh') void startFreshProject();
                    else onClose?.();
                  }}
                  className="btn-pill secondary"
                  style={{
                    flex: 1,
                    padding: '12px'
                  }}
                >
                  {exitIntentRef.current === 'fresh' ? 'Discard & Start New' : 'Discard & Exit'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Save/Clear Before Re-Generating Confirmation */}
      {showRegenerateConfirm && (
        <div role="dialog" aria-modal="true" aria-label="Regeneration confirmation" style={{
          position: 'fixed',
          top: 0, left: 0, right: 0, bottom: 0,
          background: "var(--studio-surface, #fbf8f1)",
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 10006,
          padding: '20px'
        }} onClick={(e) => { if (e.target === e.currentTarget) setShowRegenerateConfirm(false); }}>
          <div style={{
            background: "var(--studio-surface, #fbf8f1)",
            borderRadius: '20px',
            padding: '32px',
            border: "1px solid var(--studio-border, #d8d5c9)",
            maxWidth: '450px',
            width: '100%',
            textAlign: 'center',
            boxShadow: "none"
          }}>
            <div style={{
              width: '64px', height: '64px', borderRadius: '50%',
              background: "var(--studio-surface-alt, #e4e8dc)",
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              margin: '0 auto 20px'
            }}>
              <FolderPlus size={32} color="var(--studio-sage, #566954)" />
            </div>
            <h2 style={{ margin: '0 0 12px', fontSize: '1.4rem', fontWeight: '700', color: "var(--studio-ink, #202724)" }}>
              Unsaved Content
            </h2>
            <p style={{ margin: '0 0 24px', color: "var(--studio-muted, #646c64)", fontSize: '0.95rem', lineHeight: '1.5' }}>
              You have unsaved content. Save your project before generating new content?
            </p>
            <div style={{ display: 'flex', gap: '12px', flexDirection: 'column' }}>
              <button
                onClick={saveAndGenerate}
                disabled={isSavingProject}
                className="btn-pill primary"
                style={{ width: '100%', padding: '12px', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}
              >
                <FolderPlus size={18} />
                {isSavingProject ? 'Saving…' : 'Save & Generate New'}
              </button>
              <div style={{ display: 'flex', gap: '12px', flexDirection: isMobile ? 'column-reverse' : 'row' }}>
                <button
                  onClick={() => setShowRegenerateConfirm(false)}
                  className="btn-pill glass"
                  style={{ flex: 1, padding: '12px' }}
                >
                  Cancel
                </button>
                <button
                  onClick={clearAndGenerate}
                  className="btn-pill secondary"
                  style={{ flex: 1, padding: '12px' }}
                >
                  Clear & Generate New
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Preview All Creations Modal - Robust Version */}
      {showPreviewModal && (
        <div 
          style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            background: "var(--studio-surface, #fbf8f1)",
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 10003,
            padding: previewMaximized ? '0' : '20px'
          }}
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowPreviewModal(false);
          }}
        >
          <div style={{
            background: "var(--studio-surface, #fbf8f1)",
            borderRadius: previewMaximized ? '0' : '20px',
            padding: previewMaximized ? '16px' : (isMobile ? '16px' : '24px'),
            border: previewMaximized ? 'none' : "1px solid var(--studio-border, #d8d5c9)",
            width: previewMaximized ? '100%' : '100%',
            maxWidth: previewMaximized ? '100%' : '900px',
            height: previewMaximized ? '100%' : 'auto',
            maxHeight: previewMaximized ? '100%' : '90vh',
            overflowY: 'auto',
            position: 'relative',
            boxShadow: previewMaximized ? 'none' : "none"
          }}>
            {/* Header with controls */}
            <div style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              marginBottom: '24px',
              position: 'sticky',
              top: 0,
              background: previewMaximized ? "var(--studio-surface, #fbf8f1)" : 'transparent',
              padding: previewMaximized ? '8px 0 16px' : '0',
              zIndex: 5
            }}>
              <h2 style={{
                margin: 0,
                fontSize: previewMaximized ? '1.75rem' : '1.5rem',
                fontWeight: '700',
                background: "linear-gradient(135deg, var(--studio-surface, #fbf8f1), var(--studio-accent-soft, #f0ded2))",
                WebkitBackgroundClip: 'text',
                WebkitTextFillColor: 'transparent',
                backgroundClip: 'text',
                display: 'flex',
                alignItems: 'center',
                gap: '12px'
              }}>
                <Eye size={previewMaximized ? 28 : 24} color="var(--studio-sage, #566954)" />
                Preview All Creations
              </h2>
              
              <div style={{ display: 'flex', gap: '8px' }}>
                {/* Min/Max Toggle */}
                <button
                  onClick={() => setPreviewMaximized(!previewMaximized)}
                  style={{
                    background: "var(--studio-surface, #fbf8f1)",
                    border: "1px solid var(--studio-border, #d8d5c9)",
                    borderRadius: '10px',
                    padding: '10px',
                    cursor: 'pointer',
                    color: "var(--studio-ink, #202724)",
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px',
                    fontSize: '0.85rem'
                  }}
                  title={previewMaximized ? 'Minimize' : 'Maximize'}
                >
                  <Maximize2 size={18} />
                  {previewMaximized ? 'Minimize' : 'Maximize'}
                </button>
                
                {/* Close Button */}
                <button
                  onClick={() => setShowPreviewModal(false)}
                  style={{
                    background: "var(--studio-accent-soft, #f0ded2)",
                    border: "1px solid var(--studio-border, #d8d5c9)",
                    borderRadius: '10px',
                    padding: '10px',
                    cursor: 'pointer',
                    color: "var(--studio-danger, #9a4033)"
                  }}
                >
                  <X size={20} />
                </button>
              </div>
            </div>

            {/* Content Grid */}
            <div style={{ 
              display: 'grid', 
              gridTemplateColumns: isMobile ? '1fr' : (previewMaximized ? 'repeat(2, 1fr)' : 'repeat(2, 1fr)'), 
              gap: isMobile ? '16px' : (previewMaximized ? '32px' : '24px'), 
              marginBottom: '24px' 
            }}>
              {/* Lyrics Preview - Always safe */}
              <div style={{
                background: "var(--studio-surface-alt, #e4e8dc)",
                borderRadius: '16px',
                padding: isMobile ? '12px' : '16px',
                border: "1px solid var(--studio-border, #d8d5c9)"
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
                  <h3 style={{ margin: 0, color: "var(--studio-sage, #566954)", fontSize: '1rem', fontWeight: '600', display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <FileText size={18} />
                    Lyrics
                  </h3>
                  <span style={{
                    padding: '4px 10px',
                    borderRadius: '20px',
                    fontSize: '0.75rem',
                    fontWeight: '600',
                    background: safeOutputs.lyrics ? "var(--studio-surface-alt, #e4e8dc)" : "var(--studio-surface, #fbf8f1)",
                    color: safeOutputs.lyrics ? "var(--studio-sage, #566954)" : "var(--studio-muted, #646c64)"
                  }}>
                    {safeOutputs.lyrics ? '✓ Ready' : 'Pending'}
                  </span>
                </div>
                <div style={{
                  background: "var(--studio-surface-alt, #e4e8dc)",
                  borderRadius: '12px',
                  padding: '16px',
                  minHeight: previewMaximized ? '300px' : '180px',
                  maxHeight: previewMaximized ? '400px' : '200px',
                  overflowY: 'auto',
                  fontSize: '1rem',
                  lineHeight: '1.7',
                  color: safeOutputs.lyrics ? "var(--studio-ink, #202724)" : "var(--studio-muted, #646c64)",
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                  fontStyle: safeOutputs.lyrics ? 'normal' : 'italic',
                  fontFamily: "'Georgia', 'Times New Roman', serif"
                }}>
                  {safeOutputs.lyrics || 'No lyrics generated yet. Use the Lyrics generator to create lyrics.'}
                </div>
              </div>

              {/* Beat Audio Preview - Safe audio handling */}
              <div style={{
                background: "var(--studio-surface-alt, #e4e8dc)",
                borderRadius: '16px',
                padding: isMobile ? '12px' : '16px',
                border: "1px solid var(--studio-border, #d8d5c9)"
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
                  <h3 style={{ margin: 0, color: "var(--studio-sage, #566954)", fontSize: '1rem', fontWeight: '600', display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <Music size={18} />
                    Beat Audio
                  </h3>
                  <span style={{
                    padding: '4px 10px',
                    borderRadius: '20px',
                    fontSize: '0.75rem',
                    fontWeight: '600',
                    background: safeMediaUrls.audio ? "var(--studio-surface-alt, #e4e8dc)" : "var(--studio-surface, #fbf8f1)",
                    color: safeMediaUrls.audio ? "var(--studio-sage, #566954)" : "var(--studio-muted, #646c64)"
                  }}>
                    {safeMediaUrls.audio ? '✓ Ready' : 'Pending'}
                  </span>
                </div>
                <div style={{
                  background: "var(--studio-surface-alt, #e4e8dc)",
                  borderRadius: '12px',
                  padding: '16px',
                  minHeight: '100px'
                }}>
                  {safeMediaUrls.audio ? (
                    <>
                      <audio
                        controls
                        style={{ width: '100%', marginBottom: '12px' }}
                        src={formatAudioSrc(safeMediaUrls.audio)}
                        onError={(e) => devWarn('[Preview] Audio load error:', e)}
                      />
                      <div style={{ fontSize: '0.8rem', color: "var(--studio-muted, #646c64)", display: 'flex', alignItems: 'center', gap: '6px' }}>
                        <Volume2 size={14} />
                        Audio ready to play
                      </div>
                    </>
                  ) : (
                    <div style={{
                      textAlign: 'center',
                      color: "var(--studio-muted, #646c64)",
                      fontSize: '0.9rem',
                      padding: '24px',
                      fontStyle: 'italic'
                    }}>
                      No audio generated yet. Generate a beat to preview audio.
                    </div>
                  )}
                </div>
              </div>

              {/* Visual Image Preview - Safe image handling */}
              <div style={{
                background: "var(--studio-accent-soft, #f0ded2)",
                borderRadius: '16px',
                padding: isMobile ? '12px' : '16px',
                border: "1px solid var(--studio-border, #d8d5c9)"
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
                  <h3 style={{ margin: 0, color: "var(--studio-accent, #a34229)", fontSize: '1rem', fontWeight: '600', display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <ImageIcon size={18} />
                    Cover Visual
                  </h3>
                  <span style={{
                    padding: '4px 10px',
                    borderRadius: '20px',
                    fontSize: '0.75rem',
                    fontWeight: '600',
                    background: safeMediaUrls.image ? "var(--studio-surface-alt, #e4e8dc)" : "var(--studio-surface, #fbf8f1)",
                    color: safeMediaUrls.image ? "var(--studio-sage, #566954)" : "var(--studio-muted, #646c64)"
                  }}>
                    {safeMediaUrls.image ? '✓ Ready' : 'Pending'}
                  </span>
                </div>
                <div style={{
                  background: "var(--studio-surface-alt, #e4e8dc)",
                  borderRadius: '12px',
                  padding: '8px',
                  aspectRatio: '1',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  overflow: 'hidden'
                }}>
                  {safeMediaUrls.image ? (
                    <img
                      src={formatImageSrc(safeMediaUrls.image)}
                      alt="Cover Art"
                      style={{
                        width: '100%',
                        height: '100%',
                        borderRadius: '8px',
                        objectFit: 'cover'
                      }}
                      onError={(e) => {
                        devWarn('[Preview] Image load error');
                        e.target.style.display = 'none';
                      }}
                    />
                  ) : (
                    <div style={{
                      textAlign: 'center',
                      color: "var(--studio-muted, #646c64)",
                      fontSize: '0.9rem',
                      fontStyle: 'italic'
                    }}>
                      No image generated yet
                    </div>
                  )}
                </div>

                {(mediaUrls.video || musicVideoUrl) && (
                  <button type="button" onClick={tryVideoFrameFallback} disabled={generatingMedia.image || isGenerating}
                    style={{ width: '100%', marginTop: '8px', minHeight: '40px', borderRadius: '8px', border: "1px solid var(--studio-border, #d8d5c9)", background: "var(--studio-surface-alt, #e4e8dc)", color: "var(--studio-ink, #202724)", cursor: 'pointer' }}>
                    Use a frame from my video instead
                  </button>
                )}
                {/* Refine & Variation Controls */}
                {safeMediaUrls.image && (
                  <div style={{ display: 'flex', gap: '8px', marginTop: '8px' }}>
                    <button
                      onClick={() => handleGenerateImage()}
                      disabled={generatingMedia.image}
                      style={{
                        flex: 1,
                        padding: '8px 12px',
                        borderRadius: '8px',
                        background: generatingMedia.image ? "var(--studio-accent-soft, #f0ded2)" : "var(--studio-accent-soft, #f0ded2)",
                        border: "1px solid var(--studio-border, #d8d5c9)",
                        color: "var(--studio-accent, #a34229)",
                        fontSize: '0.75rem',
                        fontWeight: '600',
                        cursor: generatingMedia.image ? 'wait' : 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '6px'
                      }}
                    >
                      {generatingMedia.image ? <Loader2 size={12} className="spin" /> : <RefreshCw size={12} />}
                      {generatingMedia.image ? 'Generating...' : 'New Variation'}
                    </button>
                    <button
                      onClick={() => setShowCoverEditor(true)}
                      style={{
                        padding: '8px 12px',
                        borderRadius: '8px',
                        background: "var(--studio-surface, #fbf8f1)",
                        border: "1px solid var(--studio-border, #d8d5c9)",
                        color: "var(--studio-muted, #646c64)",
                        fontSize: '0.75rem',
                        fontWeight: '600',
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '6px'
                      }}
                    >
                      <Edit3 size={12} />
                      Edit
                    </button>
                  </div>
                )}

                {/* Image History Thumbnails */}
                {imageHistory.length > 0 && (
                  <div style={{ marginTop: '8px' }}>
                    <div style={{ fontSize: '0.65rem', color: "var(--studio-muted, #646c64)", marginBottom: '6px', fontWeight: '600' }}>
                      Previous Variations ({imageHistory.length})
                    </div>
                    <div style={{ display: 'flex', gap: '6px', overflowX: 'auto', paddingBottom: '4px' }}>
                      {imageHistory.map((imgUrl, idx) => (
                        <img
                          key={idx}
                          src={formatImageSrc(imgUrl)}
                          alt={`Variation ${idx + 1}`}
                          onClick={() => {
                            // Swap: move current to history, restore clicked one
                            setImageHistory(prev => {
                              const next = [...prev];
                              next[idx] = mediaUrls.image;
                              return next;
                            });
                            setMediaUrls(prev => ({ ...prev, image: imgUrl }));
                            mediaUrlsRef.current = { ...mediaUrlsRef.current, image: imgUrl };
                          }}
                          style={{
                            width: '48px',
                            height: '48px',
                            borderRadius: '6px',
                            objectFit: 'cover',
                            cursor: 'pointer',
                            border: "2px solid var(--studio-border, #d8d5c9)",
                            opacity: 0.7,
                            transition: 'all 0.15s',
                            flexShrink: 0
                          }}
                          onMouseEnter={(e) => { e.target.style.opacity = '1'; e.target.style.borderColor = "var(--studio-border, #d8d5c9)"; }}
                          onMouseLeave={(e) => { e.target.style.opacity = '0.7'; e.target.style.borderColor = "var(--studio-border, #d8d5c9)"; }}
                          onError={(e) => { e.target.style.display = 'none'; }}
                        />
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Video Preview - Safe video handling */}
              <div style={{
                background: "var(--studio-accent-soft, #f0ded2)",
                borderRadius: '16px',
                padding: isMobile ? '12px' : '16px',
                border: musicVideoUrl ? "1px solid var(--studio-border, #d8d5c9)" : "1px solid var(--studio-border, #d8d5c9)",
                boxShadow: musicVideoUrl ? "none" : 'none'
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
                  <h3 style={{ margin: 0, color: musicVideoUrl ? "var(--studio-sage, #566954)" : "var(--studio-warning, #806023)", fontSize: '1rem', fontWeight: '600', display: 'flex', alignItems: 'center', gap: '8px' }}>
                    {musicVideoUrl ? <Zap size={18} /> : <VideoIcon size={18} />}
                    {musicVideoUrl ? 'Professional Sync' : 'Concept Video'}
                  </h3>
                  <span style={{
                    padding: '4px 10px',
                    borderRadius: '20px',
                    fontSize: '0.75rem',
                    fontWeight: '600',
                    background: (musicVideoUrl || safeMediaUrls.video) ? "var(--studio-surface-alt, #e4e8dc)" : "var(--studio-surface, #fbf8f1)",
                    color: (musicVideoUrl || safeMediaUrls.video) ? "var(--studio-sage, #566954)" : "var(--studio-muted, #646c64)"
                  }}>
                    {musicVideoUrl ? '✓ Synced' : (safeMediaUrls.video ? '✓ Concept' : 'Pending')}
                  </span>
                </div>
                <div style={{
                  background: "var(--studio-surface-alt, #e4e8dc)",
                  borderRadius: '12px',
                  padding: '8px',
                  aspectRatio: '16/9',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  overflow: 'hidden'
                }}>
                  {(musicVideoUrl || safeMediaUrls.video) ? (
                    <video className="studio-media-stage"
                      src={formatVideoSrc(musicVideoUrl || safeMediaUrls.video)}
                      controls
                      style={{
                        width: '100%',
                        height: '100%',
                        borderRadius: '8px',
                        objectFit: 'contain',
                        backgroundColor: "var(--studio-surface, #fbf8f1)"
                      }}
                      onError={(e) => devWarn('[Preview] Video load error:', e)}
                    />
                  ) : (
                    <div style={{
                      textAlign: 'center',
                      color: "var(--studio-muted, #646c64)",
                      fontSize: '0.9rem',
                      fontStyle: 'italic'
                    }}>
                      No video generated yet
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Summary Stats */}
            <div style={{
              background: "var(--studio-surface, #fbf8f1)",
              borderRadius: '12px',
              padding: '16px',
              border: "1px solid var(--studio-border, #d8d5c9)",
              marginBottom: '20px'
            }}>
              <div style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(4, 1fr)',
                gap: '16px',
                fontSize: '0.9rem'
              }}>
                <div style={{ textAlign: 'center' }}>
                  <div style={{ color: "var(--studio-muted, #646c64)", marginBottom: '6px', fontSize: '0.8rem' }}>Lyrics</div>
                  <div style={{ fontWeight: '700', color: "var(--studio-sage, #566954)", fontSize: '1.1rem' }}>
                    {safeOutputs.lyrics ? `${safeOutputs.lyrics.length} chars` : '—'}
                  </div>
                </div>
                <div style={{ textAlign: 'center' }}>
                  <div style={{ color: "var(--studio-muted, #646c64)", marginBottom: '6px', fontSize: '0.8rem' }}>Audio</div>
                  <div style={{ fontWeight: '700', color: "var(--studio-sage, #566954)", fontSize: '1.1rem' }}>
                    {safeMediaUrls.audio ? '✓ Ready' : '—'}
                  </div>
                </div>
                <div style={{ textAlign: 'center' }}>
                  <div style={{ color: "var(--studio-muted, #646c64)", marginBottom: '6px', fontSize: '0.8rem' }}>Visual</div>
                  <div style={{ fontWeight: '700', color: "var(--studio-accent, #a34229)", fontSize: '1.1rem' }}>
                    {safeMediaUrls.image ? '✓ Ready' : '—'}
                  </div>
                </div>
                <div style={{ textAlign: 'center' }}>
                  <div style={{ color: "var(--studio-muted, #646c64)", marginBottom: '6px', fontSize: '0.8rem' }}>Video</div>
                  <div style={{ fontWeight: '700', color: "var(--studio-warning, #806023)", fontSize: '1.1rem' }}>
                    {safeMediaUrls.video ? '✓ Ready' : '—'}
                  </div>
                </div>
              </div>
            </div>

            {/* Action Buttons */}
            <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap' }}>
              <button
                onClick={() => setShowPreviewModal(false)}
                style={{
                  flex: 1,
                  minWidth: '120px',
                  padding: '14px',
                  borderRadius: '12px',
                  background: "var(--studio-surface, #fbf8f1)",
                  border: "1px solid var(--studio-border, #d8d5c9)",
                  color: "var(--studio-ink, #202724)",
                  fontWeight: '600',
                  cursor: 'pointer',
                  fontSize: '0.95rem'
                }}
              >
                Close Preview
              </button>
              
              <button
                onClick={() => {
                  setShowPreviewModal(false);
                  setMaximizedSlot(null);
                  setShowCreateProject(true);
                }}
                style={{
                  flex: 1,
                  minWidth: '140px',
                  padding: '14px',
                  borderRadius: '12px',
                  background: "linear-gradient(135deg, var(--studio-surface, #fbf8f1), var(--studio-accent-soft, #f0ded2))",
                  border: 'none',
                  color: "var(--studio-ink, #202724)",
                  fontWeight: '700',
                  cursor: 'pointer',
                  fontSize: '0.95rem',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '8px'
                }}
              >
                <FolderPlus size={18} />
                Save Project
              </button>
              
              <button
                onClick={() => {
                  setShowPreviewModal(false);
                  handleCreateFinalMix();
                }}
                disabled={creatingFinalMix || !hasMixSources}
                title={hasMixSources ? 'Render vocals and accompaniment together' : 'Generate or load both vocals and accompaniment first'}
                style={{
                  flex: 1,
                  minWidth: '140px',
                  padding: '14px',
                  borderRadius: '12px',
                  background: (creatingFinalMix || !hasMixSources)
                    ? "var(--studio-surface-alt, #e4e8dc)"
                    : "var(--studio-surface-alt, #e4e8dc)",
                  border: "1px solid var(--studio-border, #d8d5c9)",
                  color: "var(--studio-sage, #566954)",
                  fontWeight: '600',
                  cursor: (creatingFinalMix || !hasMixSources) ? 'not-allowed' : 'pointer',
                  fontSize: '0.95rem',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '8px',
                  opacity: !hasMixSources ? 0.5 : 1
                }}
              >
                {creatingFinalMix ? (
                  <>
                    <Loader2 size={16} className="spin" />
                    Creating...
                  </>
                ) : (
                  <>
                    <Zap size={16} />
                    Final Mix
                  </>
                )}
              </button>

              {(mediaUrls.mixedAudio || finalMixPreview?.mixedAudioUrl) && (
                <button
                  onClick={handleDownloadMasterMix}
                  style={{
                    flex: 1,
                    minWidth: '140px',
                    padding: '14px',
                    borderRadius: '12px',
                    background: "var(--studio-accent-soft, #f0ded2)",
                    border: "1px solid var(--studio-border, #d8d5c9)",
                    color: "var(--studio-danger, #9a4033)",
                    fontWeight: '600',
                    cursor: 'pointer',
                    fontSize: '0.95rem',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '8px'
                  }}
                >
                  <Download size={16} />
                  Download Master
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Cover Art Editor Modal */}
      {showCoverEditor && mediaUrls.image && (
        <Suspense fallback={null}>
          <CoverArtEditor
            imageUrl={mediaUrls.image}
            onSave={(dataUrl) => {
              setMediaUrls(prev => ({ ...prev, image: dataUrl }));
              mediaUrlsRef.current = { ...mediaUrlsRef.current, image: dataUrl };
              setShowCoverEditor(false);
              toast.success('Cover art updated!');
            }}
            onClose={() => setShowCoverEditor(false)}
            songTitle={songIdea}
            artistName={existingProject?.name || ''}
          />
        </Suspense>
      )}

      {/* CSS */}
      <style>{`
        .loading-dots {
          display: flex;
          gap: 4px;
        }
        .loading-dots span {
          width: 8px;
          height: 8px;
          border-radius: 50%;
          animation: bounce 1.4s infinite ease-in-out both;
        }
        .loading-dots span:nth-child(1) { animation-delay: -0.32s; }
        .loading-dots span:nth-child(2) { animation-delay: -0.16s; }
        .loading-dots span:nth-child(3) { animation-delay: 0s; }
        
        @keyframes bounce {
          0%, 80%, 100% { transform: scale(0); opacity: 0.5; }
          40% { transform: scale(1); opacity: 1; }
        }
        
        .spin {
          animation: spin 1s linear infinite;
        }
        
        @keyframes spin {
          from { transform: rotate(0deg); }
          to { transform: rotate(360deg); }
        }
        
        .animate-fadeIn {
          animation: fadeIn 0.3s ease;
        }
        
        @keyframes fadeIn {
          from { opacity: 0; }
          to { opacity: 1; }
        }

        .studio-orchestrator-overlay .pulse-next-btn { animation: none; }
      `}</style>
    </div>
  );
}
