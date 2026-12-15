import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AudioEncoder, InvalidAudioError, parseDuration, parsePeak, SILENT_PEAK_DB } from './audio.js';

const hasFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

function audioSample(source: string, seconds: number) {
  const file = join(mkdtempSync(join(tmpdir(), 'c2pass-audio-')), 'sample.webm');
  execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', source, '-t', String(seconds), '-c:a', 'libopus', file]);
  return readFileSync(file);
}

describe('audio parsing', () => {
  it('reads the duration and the peak from FFmpeg output', () => {
    expect(parseDuration('size=1kB time=00:00:02.00 x\nsize=2kB time=00:01:41.26 bitrate=1')).toBe(101.3);
    expect(parsePeak('[Parsed_volumedetect_0] max_volume: -3.2 dB')).toBe(-3.2);
    expect(parsePeak('max_volume: -inf dB')).toBe(-Infinity);
    expect(parseDuration('nothing')).toBeNull();
  });
});

describe.skipIf(!hasFfmpeg)('AudioEncoder', () => {
  const encoder = new AudioEncoder('ffmpeg');

  it('re-encodes a WebM/Opus recording to MP3 and measures it', async () => {
    const out = await encoder.encode(audioSample('sine=f=440', 4), 'audio/webm', 'recording');
    expect(out.encoded).toBe(true);
    expect(out.contentType).toBe('audio/mpeg');
    expect(out.data.subarray(0, 3).toString('latin1') === 'ID3' || out.data[0] === 0xff).toBe(true);
    expect(out.duration).toBeGreaterThan(3.5);
    expect(out.duration).toBeLessThan(4.5);
    expect(out.peakDb!).toBeGreaterThan(SILENT_PEAK_DB);
  });

  it('flags a silent recording', async () => {
    const out = await encoder.encode(audioSample('anullsrc=r=48000:cl=mono', 3), 'audio/webm', 'recording');
    expect(out.peakDb!).toBeLessThan(SILENT_PEAK_DB);
  });

  it('rejects a file that is not audio', async () => {
    await expect(encoder.encode(Buffer.from('not audio at all'), 'audio/webm', 'recording')).rejects.toBeInstanceOf(InvalidAudioError);
  });

  it('stores files unchanged when FFmpeg is off', async () => {
    const out = await new AudioEncoder(null).encode(Buffer.from('x'), 'audio/ogg', 'listening');
    expect(out).toMatchObject({ encoded: false, contentType: 'audio/ogg', duration: null });
  });
});
