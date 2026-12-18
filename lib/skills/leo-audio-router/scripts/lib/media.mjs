import fs from "node:fs";
import path from "node:path";
import { findExecutable, runCmd } from "./uv.mjs";

export function probeFfmpeg() {
  const ffmpeg = findExecutable(["ffmpeg"]);
  const ffprobe = findExecutable(["ffprobe"]);
  let version = null;
  if (ffmpeg) {
    const res = runCmd(ffmpeg, ["-version"], { timeoutMs: 3000 });
    if (res.ok && res.stdout) {
      const m = res.stdout.match(/ffmpeg version\s+([^\s]+)/i);
      version = m ? m[1] : res.stdout.split(/\r?\n/)[0];
    }
  }
  return {
    ffmpegInstalled: Boolean(ffmpeg),
    ffprobeInstalled: Boolean(ffprobe),
    ffmpegPath: ffmpeg,
    ffprobePath: ffprobe,
    version,
  };
}

/**
 * Inspect duration, sample rate, channels, and codec via ffprobe.
 */
export function probeAudioFile(filePath) {
  const absPath = path.resolve(filePath);
  if (!fs.existsSync(absPath)) {
    return { exists: false, path: absPath, error: "Input file does not exist" };
  }
  const stat = fs.statSync(absPath);
  const ffprobe = findExecutable(["ffprobe"]);
  const ext = path.extname(absPath).toLowerCase();

  if (!ffprobe) {
    return {
      exists: true,
      path: absPath,
      ext,
      sizeBytes: stat.size,
      ffprobeAvailable: false,
      durationSec: null,
      sampleRate: null,
      channels: null,
      codec: null,
    };
  }

  const res = runCmd(
    ffprobe,
    ["-v", "quiet", "-print_format", "json", "-show_format", "-show_streams", absPath],
    { timeoutMs: 6000 }
  );

  if (!res.ok) {
    return {
      exists: true,
      path: absPath,
      ext,
      sizeBytes: stat.size,
      ffprobeAvailable: true,
      durationSec: null,
      sampleRate: null,
      channels: null,
      codec: null,
      probeError: res.stderr || res.error,
    };
  }

  try {
    const data = JSON.parse(res.stdout);
    const audioStream = (data.streams || []).find((s) => s.codec_type === "audio") || null;
    const durationRaw = audioStream?.duration || data.format?.duration;
    return {
      exists: true,
      path: absPath,
      ext,
      sizeBytes: stat.size,
      ffprobeAvailable: true,
      hasAudioStream: Boolean(audioStream),
      durationSec: durationRaw ? Number.parseFloat(durationRaw) : null,
      sampleRate: audioStream?.sample_rate ? Number.parseInt(audioStream.sample_rate, 10) : null,
      channels: audioStream?.channels ?? null,
      codec: audioStream?.codec_name || null,
    };
  } catch (err) {
    return {
      exists: true,
      path: absPath,
      ext,
      sizeBytes: stat.size,
      ffprobeAvailable: true,
      probeError: err.message,
    };
  }
}

/**
 * Convert non-WAV or non-48kHz audio to a temporary WAV when a CLI requires strict WAV/48kHz input.
 */
export function convertToWav(inputPath, outWavPath, { sampleRate = null } = {}) {
  const ffmpeg = findExecutable(["ffmpeg"]);
  if (!ffmpeg) {
    throw new Error("ffmpeg is required to transcode input audio to WAV, but was not found on PATH.");
  }
  const args = ["-y", "-i", inputPath, "-vn"];
  if (sampleRate) {
    args.push("-ar", String(sampleRate));
  }
  args.push("-c:a", "pcm_s16le", outWavPath);
  const res = runCmd(ffmpeg, args, { timeoutMs: 120000 });
  if (!res.ok) {
    throw new Error(`ffmpeg conversion failed: ${res.stderr || res.error}`);
  }
  return outWavPath;
}
