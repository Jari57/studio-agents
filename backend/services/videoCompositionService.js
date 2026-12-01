/**
 * Video Composition Service
 * Handles video generation, stitching, and beat synchronization
 * Supports generating multiple video segments and composing them together
 */

const ffmpeg = require('fluent-ffmpeg');
const path = require('path');
const fs = require('fs');
const https = require('https');
const http = require('http');

// fluent-ffmpeg only puts the last stderr line ("Conversion failed!") on the
// error. Keep the tail of ffmpeg's own diagnostics so a failed job says why.
function describeFfmpegError(err, stderr) {
  const tail = String(stderr || '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line && !/^(frame=|size=|Conversion failed!$)/.test(line))
    .slice(-4)
    .join(' | ');
  const base = err?.message || 'ffmpeg failed';
  return tail && !base.includes(tail) ? `${base} — ${tail}`.slice(0, 600) : base;
}

// libx264 with yuv420p needs even dimensions. Hailuo returns portrait
// 768x1024 shots; the old `scale=1280:-1` produced 1280x1707 and ffmpeg 7+
// aborted the whole beat-sync pass with "height not divisible by 2".
const EVEN_DIMENSIONS_FILTER = 'scale=trunc(iw/2)*2:trunc(ih/2)*2';

// The Railway image includes FFmpeg, its subtitle filter, and a bundled font.
if (fs.existsSync('/usr/bin/ffmpeg')) {
  ffmpeg.setFfmpegPath('/usr/bin/ffmpeg');
} else {
  try {
    const ffmpegStatic = require('ffmpeg-static');
    if (ffmpegStatic) ffmpeg.setFfmpegPath(ffmpegStatic);
  } catch (_error) { /* fall back to PATH */ }
}

/**
 * Download file from URL
 */
function downloadFile(url, destPath) {
  // Handle base64 data URIs (data:video/mp4;base64,...) — may appear when AI providers return inline data
  if (typeof url === 'string' && url.startsWith('data:')) {
    const match = url.match(/^data:[^;]+;base64,(.+)$/s);
    if (!match) return Promise.reject(new Error('Invalid data URI format in downloadFile'));
    fs.writeFileSync(destPath, Buffer.from(match[1], 'base64'));
    return Promise.resolve(destPath);
  }

  return new Promise((resolve, reject) => {
    const protocol = url.startsWith('https') ? https : http;
    const file = fs.createWriteStream(destPath);

    protocol.get(url, (response) => {
      if (response.statusCode !== 200) {
        reject(new Error(`Download failed: ${response.statusCode}`));
        return;
      }
      response.pipe(file);
      file.on('finish', () => {
        file.close();
        resolve(destPath);
      });
    }).on('error', (err) => {
      fs.unlink(destPath, () => {});
      reject(err);
    });
  });
}

/**
 * Generate multiple video segments and compose them into final video
 * Optionally syncs scene cuts to beat markers
 */
async function composeVideoWithBeats(
  videoSegments, // Array of { url, duration, beatMarkers? }
  audioPath, // Path to final audio file
  outputPath, // Output video file path
  beatMarkers, // Beat timestamps (ms) for sync points
  logger
) {
  return new Promise((resolve, reject) => {
    try {
      if (!videoSegments || videoSegments.length === 0) {
        reject(new Error('No video segments provided'));
        return;
      }

      if (logger) logger.info('Starting video composition', {
        segments: videoSegments.length,
        hasAudio: !!audioPath,
        hasBeats: beatMarkers?.length || 0
      });

      // Create concat demux file for ffmpeg
      const tempDir = path.dirname(outputPath);
      const concatFile = path.join(tempDir, `concat_${Date.now()}.txt`);
      
      let concatContent = '';
      videoSegments.forEach(segment => {
        concatContent += `file '${segment.path}'\n`;
        concatContent += `duration ${segment.duration || 5}\n`;
      });

      fs.writeFileSync(concatFile, concatContent);

      if (logger) logger.info('Concat file created', { 
        file: concatFile,
        content: concatContent.split('\n').length 
      });

      // Build ffmpeg command
      let cmd = ffmpeg(concatFile)
        .inputOptions(['-f concat', '-safe 0', '-protocol_whitelist file,http,https,tcp,tls'])
        .outputOptions([
          '-c:v libx264',
          '-preset fast',
          '-crf 23',
          '-c:a aac',
          '-b:a 192k',
          '-movflags +faststart'
        ]);

      // Add audio if provided
      if (audioPath) {
        cmd = cmd.input(audioPath)
          .outputOptions([
            '-shortest', // End when shorter stream ends
            '-map 0:v:0', // Map video from first input
            '-map 1:a:0'  // Map audio from second input
          ]);
      }

      cmd = cmd.output(outputPath)
        .on('start', (cmdLine) => {
          if (logger) logger.info('FFmpeg composition started', { command: cmdLine });
        })
        .on('progress', (progress) => {
          if (logger) logger.debug('Composition progress', {
            frames: progress.currentFps,
            currentTime: progress.timemark
          });
        })
        .on('end', () => {
          if (logger) logger.info('Composition complete', { output: outputPath });
          
          // Cleanup
          try {
            fs.unlinkSync(concatFile);
          } catch (_e) { /* ignore */ }
          
          resolve({ success: true, outputPath });
        })
        .on('error', (err, _stdout, stderr) => {
          const detail = describeFfmpegError(err, stderr);
          if (logger) logger.error('Composition error', { error: detail });
          
          // Cleanup
          try {
            fs.unlinkSync(concatFile);
            fs.unlinkSync(outputPath);
          } catch (_e) { /* ignore */ }
          
          reject(new Error(detail));
        });

      cmd.run();
    } catch (error) {
      if (logger) logger.error('Video composition setup error', { error: error.message });
      reject(error);
    }
  });
}


const MUSIC_VIDEO_FPS = 30;

function planMusicVideoCuts(duration, beatMarkers, shotCount) {
  const fps = MUSIC_VIDEO_FPS;
  const totalFrames = Math.max(1, Math.ceil(duration * fps));
  const beats = beatMarkers.map(ms => Math.round(ms * fps / 1000)).sort((a, b) => a - b);
  const scenes = [];

  // Let shots breathe, preferring a nearby onset over a regular timed cut.
  for (let start = 0; start < totalFrames;) {
    let end = Math.min(start + 6 * fps, totalFrames);
    if (end < totalFrames) {
      const latest = Math.min(end, totalFrames - fps);
      const target = start + 4.5 * fps;
      const candidates = beats.filter(beat => beat >= start + 3 * fps && beat <= latest);
      end = candidates.reduce((best, beat) => best === null || Math.abs(beat - target) < Math.abs(best - target) ? beat : best, null) ?? latest;
    }
    scenes.push({ source: scenes.length % shotCount, frames: end - start, cutAtMs: Math.round(end * 1000 / fps) });
    start = end;
  }
  return scenes;
}

async function renderMusicVideoEdit(shots, audioPath, scenes, outputPath) {
  const render = ffmpeg();
  const filters = [];
  shots.forEach((shot, source) => {
    render.input(shot.path);
    const occurrences = scenes.map((scene, i) => scene.source === source ? i : -1).filter(i => i >= 0);
    if (!occurrences.length) return;
    const labels = occurrences.map(i => `[shot${i}]`).join('');
    const split = occurrences.length > 1 ? `,split=${occurrences.length}` : '';
    const normalize = `fps=${MUSIC_VIDEO_FPS},scale=1280:720:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=1280:720:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p`;
    filters.push(`[${source}:v]${normalize},tpad=stop_mode=clone:stop_duration=6${split}${labels}`);
  });
  scenes.forEach((scene, i) => {
    const zoom = scene.framing === 'Close-up' ? ',crop=1088:612,scale=1280:720' : scene.framing === 'Medium' ? ',crop=1216:684,scale=1280:720' : '';
    filters.push(`[shot${i}]trim=end_frame=${scene.frames},setpts=PTS-STARTPTS${zoom},setsar=1[scene${i}]`);
  });
  const sceneInputs = scenes.map((_, i) => `[scene${i}]`).join('');
  filters.push(`${sceneInputs}concat=n=${scenes.length}:v=1:a=0[edit]`);

  return new Promise((resolve, reject) => {
    render.input(audioPath)
      .complexFilter(filters, 'edit')
      .outputOptions([
        '-filter_complex_threads 2', `-map ${shots.length}:a:0`, '-shortest',
        '-c:v libx264', '-preset fast', '-crf 20', '-c:a aac', '-b:a 192k', '-movflags +faststart'
      ])
      .output(outputPath)
      .once('end', () => resolve(outputPath))
      .once('error', (err, _stdout, stderr) => {
        fs.unlink(outputPath, () => {});
        reject(new Error(describeFfmpegError(err, stderr)));
      })
      .run();
  });
}

const assTime = seconds => {
  const hundredths = Math.round(seconds * 100);
  const minutes = Math.floor(hundredths / 6000);
  const rest = hundredths % 6000;
  return '0:' + String(minutes).padStart(2, '0') + ':' + (rest / 100).toFixed(2).padStart(5, '0');
};

function renderVerticalPromo(input, output, { start, duration, captions }) {
  const filters = ['scale=720:1280:force_original_aspect_ratio=increase:force_divisible_by=2', 'crop=720:1280', 'setsar=1'];
  if (captions.length) {
    const captionFile = path.join(path.dirname(output), 'captions.ass');
    const header = '[Script Info]\nScriptType: v4.00+\nPlayResX: 720\nPlayResY: 1280\nWrapStyle: 0\n'
      + '[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n'
      + 'Style: Default,DejaVu Sans,44,&H00FFFFFF,&H000000FF,&H00151515,&H50151515,-1,0,0,0,100,100,0,0,1,3,1,2,62,62,225,1\n'
      + '[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n';
    const step = duration / captions.length;
    const events = captions.map((line, i) => 'Dialogue: 0,' + assTime(i * step) + ',' + assTime((i + 1) * step)
      + ',Default,,0,0,0,,' + line.replace(/[{}\\\u0000-\u001f]/g, ' '));
    fs.writeFileSync(captionFile, header + events.join('\n'));
    const filename = captionFile.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "'\\''");
    filters.push("ass=filename='" + filename + "'");
  }
  return new Promise((resolve, reject) => {
    ffmpeg(input).seekInput(start).duration(duration).videoFilters(filters)
      .outputOptions(['-map 0:v:0', '-map 0:a:0', '-c:v libx264', '-preset fast', '-crf 20', '-pix_fmt yuv420p',
        '-c:a aac', '-b:a 160k', '-movflags +faststart'])
      .output(output).once('end', () => resolve(output))
      .once('error', (error, _stdout, stderr) => reject(new Error(describeFfmpegError(error, stderr))))
      .run();
  });
}

/**
 * Add synchronized cuts/transitions at beat markers
 * Creates keyframe markers for beat-synced scene changes
 */
async function createBeatSyncedVideo(
  baseVideoPath,
  audioPath,
  beatMarkers, // Array of beat timestamps in ms
  outputPath,
  logger
) {
  return new Promise((resolve, reject) => {
    try {
      if (logger) logger.info('Creating beat-synced video', {
        video: baseVideoPath,
        beats: beatMarkers.length,
        output: outputPath
      });

      // Build complex filter for beat-synced transitions
      let filterComplex = '';
      
      // If we have beat markers, create transitions at beat points
      if (beatMarkers && beatMarkers.length > 0) {
        // limit to first 40 beats to avoid too long command lines
        const activeBeats = beatMarkers.slice(0, 40);
        
        const enableExpr = activeBeats.map(beat => {
          const t = (beat / 1000).toFixed(3);
          return `between(t,${t},${(parseFloat(t)+0.1).toFixed(3)})`;
        }).join('+');

        // Apply brightness flash and contrast boost on beats. `eval=frame` is
        // required for `t` to be re-evaluated per frame; the default (init)
        // evaluates the expression once and never flashes.
        filterComplex = `${EVEN_DIMENSIONS_FILTER},eq=brightness='if(${enableExpr},0.12,0)':contrast='if(${enableExpr},1.25,1)':eval=frame`;
        
        if (logger) logger.info('Generated beat-sync filter', { beatCount: activeBeats.length });
      }

      // If no beat-specific filter, only normalize dimensions for the encoder.
      if (!filterComplex) {
        filterComplex = EVEN_DIMENSIONS_FILTER;
      }

      let cmd = ffmpeg(baseVideoPath)
        .audioCodec('aac')
        .videoCodec('libx264')
        .outputOptions([
          '-preset fast',
          '-crf 23',
          '-movflags +faststart',
          `-vf ${filterComplex}` // Apply filters
        ]);

      // Add audio
      if (audioPath) {
        cmd = cmd.input(audioPath)
          .outputOptions([
            '-map 0:v:0',
            '-map 1:a:0',
            '-shortest'
          ]);
      }

      cmd = cmd.output(outputPath)
        .on('start', (cmdLine) => {
          if (logger) logger.info('Beat sync started', { cmdLine });
        })
        .on('end', () => {
          if (logger) logger.info('Beat-synced video created', { output: outputPath });
          resolve({ success: true, outputPath, beatCount: beatMarkers.length });
        })
        .on('error', (err, _stdout, stderr) => {
          const detail = describeFfmpegError(err, stderr);
          if (logger) logger.error('Beat sync error', { error: detail });
          reject(new Error(detail));
        });

      cmd.run();
    } catch (error) {
      if (logger) logger.error('Beat sync setup error', { error: error.message });
      reject(error);
    }
  });
}

/**
 * Ensure video has correct format and codec
 * Converts/normalizes video to compatible format
 */
async function normalizeVideo(inputPath, outputPath, logger) {
  return new Promise((resolve, reject) => {
    try {
      if (logger) logger.info('Normalizing video format', { input: inputPath });

      ffmpeg(inputPath)
        .outputOptions([
          '-c:v libx264',
          '-preset fast',
          '-crf 23',
          '-c:a aac',
          '-b:a 192k',
          '-movflags +faststart'
        ])
        .output(outputPath)
        .on('end', () => {
          if (logger) logger.info('Video normalized', { output: outputPath });
          resolve({ success: true, outputPath });
        })
        .on('error', (err) => {
          if (logger) logger.error('Normalization error', { error: err.message });
          reject(err);
        })
        .run();
    } catch (error) {
      if (logger) logger.error('Normalization setup error', { error: error.message });
      reject(error);
    }
  });
}

/**
 * Get video metadata (duration, codec, resolution, etc.)
 */
async function getVideoMetadata(videoPath, logger) {
  return new Promise((resolve, reject) => {
    try {
      ffmpeg.ffprobe(videoPath, (err, metadata) => {
        if (err) {
          if (logger) logger.error('Failed to get metadata', { error: err.message });
          reject(err);
          return;
        }

        const videoStream = metadata.streams.find(s => s.codec_type === 'video');
        const audioStream = metadata.streams.find(s => s.codec_type === 'audio');

        const info = {
          duration: metadata.format.duration,
          bitrate: metadata.format.bit_rate,
          video: videoStream ? {
            codec: videoStream.codec_name,
            width: videoStream.width,
            height: videoStream.height,
            fps: videoStream.r_frame_rate
          } : null,
          audio: audioStream ? {
            codec: audioStream.codec_name,
            sampleRate: audioStream.sample_rate,
            channels: audioStream.channels
          } : null
        };

        if (logger) logger.debug('Video metadata retrieved', info);
        resolve(info);
      });
    } catch (error) {
      if (logger) logger.error('Metadata extraction error', { error: error.message });
      reject(error);
    }
  });
}

module.exports = {
  composeVideoWithBeats,
  planMusicVideoCuts,
  renderMusicVideoEdit,
  renderVerticalPromo,
  createBeatSyncedVideo,
  normalizeVideo,
  getVideoMetadata,
  downloadFile
};
