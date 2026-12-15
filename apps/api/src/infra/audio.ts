import { execFile, spawn } from 'node:child_process';
import { Logger } from '@nestjs/common';

/** What an encoded file is for: a candidate's spoken answer, or a listening document played to candidates. */
export type AudioProfile = 'recording' | 'listening';

export interface EncodedAudio {
  data: Buffer;
  contentType: string;
  /** Seconds, measured by FFmpeg (null when FFmpeg is off). */
  duration: number | null;
  /** Loudest peak in dBFS, measured on the original (null when FFmpeg is off). */
  peakDb: number | null;
  encoded: boolean;
}

/** A recording whose loudest peak stays below this level contains no speech (muted or unplugged microphone). */
export const SILENT_PEAK_DB = -50;

/**
 * FFmpeg settings (§4.2, « encodage audio FFmpeg »). Every file is re-encoded on upload, so storage, playback and
 * speech recognition always receive one known format, whatever the browser or phone produced (WebM, Ogg, MP4, WAV…):
 *  - recording: mono MP3, 22 kHz, 48 kbit/s, rumble filtered and loudness normalised. About 360 KB a minute, and
 *    plays everywhere, Safari included (teachers listen to it);
 *  - listening: mono MP3, 44.1 kHz, 96 kbit/s, loudness normalised to a constant level between documents.
 */
const PROFILES: Record<AudioProfile, { filter: string; output: string[]; maxSeconds: number }> = {
  recording: {
    filter: 'highpass=f=80,loudnorm=I=-16:TP=-1.5:LRA=11',
    output: ['-ac', '1', '-ar', '22050', '-c:a', 'libmp3lame', '-b:a', '48k'],
    maxSeconds: 15 * 60,
  },
  listening: {
    filter: 'loudnorm=I=-16:TP=-1.5:LRA=11',
    output: ['-ac', '1', '-ar', '44100', '-c:a', 'libmp3lame', '-b:a', '96k'],
    maxSeconds: 30 * 60,
  },
};

export class AudioEncoder {
  private readonly logger = new Logger('Audio');
  private running = 0;
  private readonly waiting: Array<() => void> = [];

  /** `binary` null turns encoding off: files are then stored as uploaded. */
  constructor(private readonly binary: string | null, private readonly maxParallel = 2, private readonly timeoutMs = 90_000) {}

  get enabled() {
    return !!this.binary;
  }

  /** Re-encodes `input`. Throws InvalidAudioError when the file is not audio FFmpeg can read. */
  async encode(input: Buffer, contentType: string, profile: AudioProfile): Promise<EncodedAudio> {
    if (!this.binary) return { data: input, contentType, duration: null, peakDb: null, encoded: false };
    await this.acquire();
    try {
      const { maxSeconds, filter, output } = PROFILES[profile];
      // One pass: the original is measured (volumedetect) and encoded at the same time.
      const { stdout, stderr } = await this.run([
        '-hide_banner', '-nostdin', '-i', 'pipe:0', '-t', String(maxSeconds), '-vn', '-map_metadata', '-1',
        '-filter_complex', `[0:a:0]asplit=2[m][e];[m]volumedetect,anullsink;[e]${filter}[out]`, '-map', '[out]',
        ...output, '-f', 'mp3', 'pipe:1',
      ], input);
      if (!stdout.length) throw new InvalidAudioError();
      return { data: stdout, contentType: 'audio/mpeg', duration: parseDuration(stderr), peakDb: parsePeak(stderr), encoded: true };
    } finally {
      this.release();
    }
  }

  private run(args: string[], input: Buffer): Promise<{ stdout: Buffer; stderr: string }> {
    return new Promise((resolve, reject) => {
      const child = spawn(this.binary!, args, { stdio: ['pipe', 'pipe', 'pipe'] });
      const out: Buffer[] = [];
      let err = '';
      const timer = setTimeout(() => child.kill('SIGKILL'), this.timeoutMs);
      child.stdout.on('data', (c: Buffer) => out.push(c));
      child.stderr.on('data', (c: Buffer) => {
        if (err.length < 64_000) err += c.toString();
      });
      child.on('error', (e) => {
        clearTimeout(timer);
        this.logger.error(`ffmpeg could not start: ${e.message}`);
        reject(e);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (code === 0) return resolve({ stdout: Buffer.concat(out), stderr: err });
        this.logger.warn(`ffmpeg exited with ${code}: ${err.split('\n').filter(Boolean).slice(-2).join(' | ')}`);
        reject(new InvalidAudioError());
      });
      // FFmpeg may stop reading early (end of the -t window, unreadable input): that is not an error here.
      child.stdin.on('error', () => undefined);
      child.stdin.end(input);
    });
  }

  private async acquire() {
    if (this.running < this.maxParallel) {
      this.running++;
      return;
    }
    await new Promise<void>((r) => this.waiting.push(r));
  }

  private release() {
    const next = this.waiting.shift();
    if (next) next();
    else this.running--;
  }
}

export class InvalidAudioError extends Error {
  constructor() {
    super('unreadable audio');
  }
}

export function parseDuration(stderr: string): number | null {
  // Last progress line: "size= 120kB time=00:00:41.23 bitrate=…"
  const times = [...stderr.matchAll(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/g)];
  const m = times.at(-1);
  if (!m) return null;
  return Math.round((Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])) * 10) / 10;
}

export function parsePeak(stderr: string): number | null {
  const m = /max_volume:\s*(-?[\d.]+|-inf) dB/.exec(stderr);
  if (!m) return null;
  return m[1] === '-inf' ? -Infinity : Number(m[1]);
}

/** The FFmpeg binary to use, or null when it is turned off ("off") or not installed (then a warning is logged once at boot). */
export async function findFfmpeg(path: string): Promise<string | null> {
  if (path === 'off') return null;
  const ok = await new Promise<boolean>((resolve) => execFile(path, ['-version'], { timeout: 10_000 }, (e) => resolve(!e)));
  if (!ok) new Logger('Audio').warn(`FFmpeg not found (${path}): audio files are stored as uploaded, without re-encoding`);
  return ok ? path : null;
}

export const AUDIO = Symbol('AUDIO');
