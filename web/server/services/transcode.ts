import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';
import type { PlaySession } from './proxy.js';

const execFileAsync = promisify(execFile);

export type TranscodeMode = 'remux' | 'videotoolbox' | 'software';

export interface MediaProbeInfo {
  available: boolean;
  container?: string;
  duration?: number;
  videoCodec?: string;
  audioCodec?: string;
  width?: number;
  height?: number;
  audioTracks: Array<{ index: number; codec: string; language?: string; title?: string }>;
  subtitleTracks: Array<{ index: number; codec: string; language?: string; title?: string }>;
  recommendedMode: 'direct' | 'remux' | 'videotoolbox';
  reason?: string;
}

interface TranscodeJob {
  id: string;
  sessionId: string;
  mode: TranscodeMode;
  audioTrack?: number;
  dir: string;
  process: ChildProcess;
  lastAccess: number;
  exited: boolean;
  errorOutput: string;
}

const TEMP_ROOT = path.join(os.tmpdir(), 'tvbox-web-hls');
const JOB_IDLE_TIMEOUT_MS = 10 * 60 * 1000;
const LOCAL_SERVER_PORT = Number(process.env.PORT || 7979);

function resolveFfmpegInput(session: PlaySession): { url: string; headers: Record<string, string> } {
  // 仅当兜底使用百度 P2SP locatedownload 链接（UA 含 P2SP）时经本机代理补全有界 Range；
  // 百度 DLNA 直链原生支持开放式 Range，直接用 -user_agent 拉流即可
  const ua = Object.entries(session.headers).find(([k]) => k.toLowerCase() === 'user-agent')?.[1] ?? '';
  if (/^https?:\/\/[^/]*baidupcs\.com\//i.test(session.url) && /P2SP/i.test(ua)) {
    return {
      url: `http://127.0.0.1:${LOCAL_SERVER_PORT}/api/proxy/stream/${session.id}`,
      headers: {},
    };
  }
  return { url: session.url, headers: session.headers };
}

function appendFfmpegHeaderArgs(args: string[], headers: Record<string, string>): void {
  const lines: string[] = [];
  let userAgent: string | undefined;
  for (const [k, v] of Object.entries(headers)) {
    const lower = k.toLowerCase();
    if (lower === 'host' || lower === 'connection' || lower === 'content-length') continue;
    const cleanVal = v.replace(/\r?\n/g, '');
    if (lower === 'user-agent') {
      userAgent = cleanVal;
      continue;
    }
    lines.push(`${k}: ${cleanVal}`);
  }
  if (userAgent) {
    args.push('-user_agent', userAgent);
  }
  if (lines.length > 0) {
    args.push('-headers', `${lines.join('\r\n')}\r\n`);
  }
}

class TranscodeService {
  private jobs = new Map<string, TranscodeJob>();
  private ffmpegAvailable: boolean | null = null;
  private videoToolboxAvailable: boolean | null = null;

  constructor() {
    fs.mkdirSync(TEMP_ROOT, { recursive: true });
    setInterval(() => this.cleanupIdle(), 60 * 1000).unref();
    process.on('exit', () => this.shutdownAll());
  }

  async checkCapabilities(): Promise<{ ffmpeg: boolean; videoToolbox: boolean }> {
    if (this.ffmpegAvailable !== null && this.videoToolboxAvailable !== null) {
      return { ffmpeg: this.ffmpegAvailable, videoToolbox: this.videoToolboxAvailable };
    }
    try {
      const { stdout } = await execFileAsync('ffmpeg', ['-hide_banner', '-encoders'], { timeout: 5000 });
      this.ffmpegAvailable = true;
      this.videoToolboxAvailable = stdout.includes('h264_videotoolbox');
    } catch {
      this.ffmpegAvailable = false;
      this.videoToolboxAvailable = false;
    }
    return { ffmpeg: this.ffmpegAvailable, videoToolbox: this.videoToolboxAvailable };
  }

  async probe(session: PlaySession): Promise<MediaProbeInfo> {
    const caps = await this.checkCapabilities();
    if (!caps.ffmpeg) {
      return {
        available: false,
        audioTracks: [],
        subtitleTracks: [],
        recommendedMode: 'direct',
        reason: '未检测到 ffmpeg/ffprobe',
      };
    }

    const args = ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams'];
    const input = resolveFfmpegInput(session);
    appendFfmpegHeaderArgs(args, input.headers);
    args.push('-rw_timeout', '15000000', input.url);

    try {
      const { stdout } = await execFileAsync('ffprobe', args, { timeout: 18_000, maxBuffer: 4 * 1024 * 1024 });
      const data = JSON.parse(stdout) as {
        format?: { format_name?: string; duration?: string };
        streams?: Array<{
          index: number;
          codec_type?: string;
          codec_name?: string;
          width?: number;
          height?: number;
          tags?: { language?: string; title?: string };
        }>;
      };

      const streams = data.streams ?? [];
      const video = streams.find(s => s.codec_type === 'video');
      const audios = streams.filter(s => s.codec_type === 'audio');
      const subs = streams.filter(s => s.codec_type === 'subtitle');
      const primaryAudio = audios[0];
      const container = data.format?.format_name ?? '';
      const duration = data.format?.duration ? Number(data.format.duration) : undefined;

      const vCodec = (video?.codec_name ?? '').toLowerCase();
      const aCodec = (primaryAudio?.codec_name ?? '').toLowerCase();

      const browserSafeAudio = ['aac', 'mp3', 'opus', 'flac', 'vorbis', ''].includes(aCodec);
      const browserSafeVideo = ['h264', 'hevc', 'h265', 'vp9', 'av1', ''].includes(vCodec);
      const containerLower = container.toLowerCase();
      const isDash = containerLower.includes('dash');
      const isMkvOrTs =
        containerLower.includes('matroska') ||
        containerLower.includes('avi') ||
        containerLower.includes('mpegts') ||
        isDash;

      let recommendedMode: MediaProbeInfo['recommendedMode'] = 'direct';
      let reason: string | undefined;

      if (!browserSafeVideo) {
        recommendedMode = 'videotoolbox';
        reason = `视频编码 ${vCodec} 浏览器不直接支持，建议转码为 H.264`;
      } else if (!browserSafeAudio || isMkvOrTs) {
        recommendedMode = 'remux';
        reason = isDash
          ? 'DASH 音视频分离流需要无损转封装为 HLS 播放'
          : !browserSafeAudio
            ? `音轨 ${aCodec.toUpperCase()} 浏览器可能无声，建议无损转封装`
            : `容器格式 ${container} 建议无损转封装为 HLS`;
      }

      return {
        available: true,
        container,
        duration: Number.isFinite(duration) ? duration : undefined,
        videoCodec: vCodec || undefined,
        audioCodec: aCodec || undefined,
        width: video?.width,
        height: video?.height,
        audioTracks: audios.map(a => ({
          index: a.index,
          codec: a.codec_name ?? 'unknown',
          language: a.tags?.language,
          title: a.tags?.title,
        })),
        subtitleTracks: subs.map(s => ({
          index: s.index,
          codec: s.codec_name ?? 'unknown',
          language: s.tags?.language,
          title: s.tags?.title,
        })),
        recommendedMode,
        reason,
      };
    } catch (err) {
      return {
        available: true,
        audioTracks: [],
        subtitleTracks: [],
        recommendedMode: 'direct',
        reason: err instanceof Error ? `探测超时或失败: ${err.message}` : '探测失败',
      };
    }
  }

  async startJob(
    session: PlaySession,
    options: { mode: TranscodeMode; startTime?: number; audioTrack?: number },
  ): Promise<{ jobId: string; playlistUrl: string; mode: TranscodeMode }> {
    const caps = await this.checkCapabilities();
    if (!caps.ffmpeg) {
      throw new Error('服务器未安装 FFmpeg，无法启用转封装/转码');
    }

    // 同一播放会话开启新任务时，停止旧任务节省 Mac mini 资源
    for (const [id, existing] of this.jobs.entries()) {
      if (existing.sessionId === session.id) {
        this.stopJob(id);
      }
    }

    const effectiveMode: TranscodeMode =
      options.mode === 'videotoolbox' && !caps.videoToolbox ? 'software' : options.mode;

    const jobId = crypto.randomBytes(10).toString('hex');
    const dir = path.join(TEMP_ROOT, jobId);
    fs.mkdirSync(dir, { recursive: true });

    const playlistPath = path.join(dir, 'index.m3u8');
    const segmentPattern = path.join(dir, 'seg_%05d.ts');

    const args: string[] = ['-hide_banner', '-loglevel', 'warning'];
    const input = resolveFfmpegInput(session);
    appendFfmpegHeaderArgs(args, input.headers);
    args.push('-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5');
    if (options.startTime && options.startTime > 1) {
      args.push('-ss', String(Math.floor(options.startTime)));
    }
    args.push('-i', input.url);

    // 选轨
    args.push('-map', '0:v:0');
    if (options.audioTrack !== undefined) {
      args.push('-map', `0:${options.audioTrack}`);
    } else {
      args.push('-map', '0:a:0?');
    }

    if (effectiveMode === 'remux') {
      // 视频无损直通，仅将音频实时转为浏览器通用立体声 AAC
      args.push('-c:v', 'copy', '-c:a', 'aac', '-ac', '2', '-b:a', '192k');
    } else if (effectiveMode === 'videotoolbox') {
      // Mac mini Apple Silicon VideoToolbox 硬件编码
      args.push(
        '-c:v',
        'h264_videotoolbox',
        '-b:v',
        '8000k',
        '-allow_sw',
        '1',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-ac',
        '2',
        '-b:a',
        '192k',
      );
    } else {
      args.push(
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-crf',
        '22',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-ac',
        '2',
        '-b:a',
        '192k',
      );
    }

    args.push(
      '-f',
      'hls',
      '-hls_time',
      '4',
      '-hls_list_size',
      '0',
      '-hls_playlist_type',
      'event',
      '-hls_flags',
      'independent_segments',
      '-hls_segment_filename',
      segmentPattern,
      playlistPath,
    );

    const child = spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] });
    const job: TranscodeJob = {
      id: jobId,
      sessionId: session.id,
      mode: effectiveMode,
      audioTrack: options.audioTrack,
      dir,
      process: child,
      lastAccess: Date.now(),
      exited: false,
      errorOutput: '',
    };

    child.stderr?.on('data', chunk => {
      const text = String(chunk);
      job.errorOutput = (job.errorOutput + text).slice(-2000);
    });
    child.on('exit', () => {
      job.exited = true;
    });

    this.jobs.set(jobId, job);

    // 等待首个 m3u8 列表和第一片 ts 生成（最多 20 秒）
    for (let i = 0; i < 200; i++) {
      if (fs.existsSync(playlistPath)) {
        const text = fs.readFileSync(playlistPath, 'utf8');
        if (text.includes('seg_00000.ts')) {
          return {
            jobId,
            playlistUrl: `/api/transcode/${jobId}/index.m3u8`,
            mode: effectiveMode,
          };
        }
      }
      if (job.exited) {
        this.stopJob(jobId);
        throw new Error(`FFmpeg 启动失败: ${job.errorOutput || '未知错误'}`);
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }

    this.stopJob(jobId);
    throw new Error('FFmpeg 转封装起播超时（20s）');
  }

  getJobFile(jobId: string, filename: string): string | null {
    const job = this.jobs.get(jobId);
    if (!job) return null;
    if (!/^[a-zA-Z0-9_.-]+$/.test(filename)) return null;
    job.lastAccess = Date.now();
    const full = path.join(job.dir, filename);
    if (!fs.existsSync(full)) return null;
    return full;
  }

  stopJob(jobId: string): void {
    const job = this.jobs.get(jobId);
    if (!job) return;
    this.jobs.delete(jobId);
    if (!job.exited && !job.process.killed) {
      try {
        job.process.kill('SIGKILL');
      } catch {
        // ignore
      }
    }
    try {
      fs.rmSync(job.dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }

  private cleanupIdle(): void {
    const now = Date.now();
    for (const [id, job] of this.jobs.entries()) {
      if (now - job.lastAccess > JOB_IDLE_TIMEOUT_MS) {
        this.stopJob(id);
      }
    }
  }

  shutdownAll(): void {
    for (const id of [...this.jobs.keys()]) {
      this.stopJob(id);
    }
  }
}

export const transcodeService = new TranscodeService();
