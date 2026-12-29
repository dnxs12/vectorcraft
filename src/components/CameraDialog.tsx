import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { JSX } from 'react';
import { CameraOff, Grid3x3, RefreshCw, SwitchCamera, X } from 'lucide-react';

/**
 * CameraDialog
 * ─────────────
 * Live camera capture with a framing overlay. Frames never leave the device:
 * the stream is rendered into a <video> and a single frame is copied into a
 * canvas on capture. All tracks are stopped on close / unmount.
 */

const CONSENT_KEY = 'vc_camera_consent';
const ICON = { size: 16, strokeWidth: 1.75 } as const;

type Facing = 'environment' | 'user';
type Phase = 'consent' | 'starting' | 'live' | 'error' | 'captured';

interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

function hasConsent(): boolean {
  try {
    return localStorage.getItem(CONSENT_KEY) === '1';
  } catch {
    return false;
  }
}

function storeConsent() {
  try {
    localStorage.setItem(CONSENT_KEY, '1');
  } catch {
    /* storage unavailable — consent just isn't remembered */
  }
}

function describeError(err: unknown): string {
  const name = err instanceof DOMException || err instanceof Error ? err.name : '';
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'Camera access was blocked. Allow it in your browser settings and try again.';
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'No camera was found on this device.';
    case 'NotReadableError':
    case 'AbortError':
      return 'The camera is in use by another application.';
    default:
      return 'The camera could not be started.';
  }
}

/** Fit a w×h box inside a container (object-fit: contain). */
function fitRect(cw: number, ch: number, w: number, h: number): Rect {
  if (!cw || !ch || !w || !h) return { left: 0, top: 0, width: cw, height: ch };
  const s = Math.min(cw / w, ch / h);
  const width = w * s;
  const height = h * s;
  return { left: (cw - width) / 2, top: (ch - height) / 2, width, height };
}

export function CameraDialog(props: {
  open: boolean;
  onClose: () => void;
  onCapture: (dataUrl: string) => void;
}): JSX.Element | null {
  const { open, onClose, onCapture } = props;

  const [phase, setPhase] = useState<Phase>('consent');
  const [error, setError] = useState('');
  const [facing, setFacing] = useState<Facing>('environment');
  const [mirrored, setMirrored] = useState(false);
  const [showGrid, setShowGrid] = useState(true);
  const [canSwitch, setCanSwitch] = useState(false);
  const [still, setStill] = useState<string | null>(null);
  const [videoSize, setVideoSize] = useState({ w: 0, h: 0 });
  const [stage, setStage] = useState({ w: 0, h: 0 });

  const videoRef = useRef<HTMLVideoElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const requestId = useRef(0);

  const stopStream = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
  }, []);

  const start = useCallback(
    async (want: Facing) => {
      const id = ++requestId.current;
      stopStream();
      setPhase('starting');
      setError('');

      if (!navigator.mediaDevices?.getUserMedia) {
        setError('This browser does not support camera access.');
        setPhase('error');
        return;
      }

      let stream: MediaStream | null = null;
      let lastErr: unknown = null;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: {
            facingMode: { ideal: want },
            width: { ideal: 1920 },
            height: { ideal: 1080 },
          },
        });
      } catch (err) {
        lastErr = err;
        const name = err instanceof DOMException ? err.name : '';
        // Permission denials won't be fixed by relaxing constraints.
        if (name !== 'NotAllowedError' && name !== 'SecurityError') {
          try {
            stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: true });
          } catch (err2) {
            lastErr = err2;
          }
        }
      }

      // Dialog closed or another request started while we were waiting.
      if (id !== requestId.current) {
        stream?.getTracks().forEach((t) => t.stop());
        return;
      }
      if (!stream) {
        setError(describeError(lastErr));
        setPhase('error');
        return;
      }

      streamRef.current = stream;
      const track = stream.getVideoTracks()[0];
      const actual = (track?.getSettings?.().facingMode as string | undefined) ?? want;
      setMirrored(actual === 'user');

      try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        if (id === requestId.current) {
          setCanSwitch(devices.filter((d) => d.kind === 'videoinput').length > 1);
        }
      } catch {
        setCanSwitch(false);
      }

      const video = videoRef.current;
      if (video) {
        video.srcObject = stream;
        try {
          await video.play();
        } catch {
          /* autoplay may reject transiently; the muted video still renders */
        }
      }
      if (id === requestId.current) setPhase('live');
    },
    [stopStream],
  );

  // Open / close lifecycle.
  useEffect(() => {
    if (!open) return;
    setStill(null);
    setFacing('environment');
    if (hasConsent()) {
      void start('environment');
    } else {
      setPhase('consent');
    }
    return () => {
      requestId.current++;
      stopStream();
    };
  }, [open, start, stopStream]);

  // Track the stage size so the framing overlay matches the visible video rect.
  useLayoutEffect(() => {
    if (!open) return;
    const el = stageRef.current;
    if (!el) return;
    const update = () => setStage({ w: el.clientWidth, h: el.clientHeight });
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [open, phase === 'consent']);

  const allow = useCallback(() => {
    storeConsent();
    void start(facing);
  }, [facing, start]);

  const switchCamera = useCallback(() => {
    const next: Facing = facing === 'environment' ? 'user' : 'environment';
    setFacing(next);
    void start(next);
  }, [facing, start]);

  const capture = useCallback(() => {
    const video = videoRef.current;
    if (!video || phase !== 'live') return;
    const w = video.videoWidth;
    const h = video.videoHeight;
    if (!w || !h) return;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    if (mirrored) {
      ctx.translate(w, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(video, 0, 0, w, h);
    setStill(canvas.toDataURL('image/png'));
    video.pause();
    setPhase('captured');
  }, [mirrored, phase]);

  const retake = useCallback(() => {
    setStill(null);
    const video = videoRef.current;
    if (video && streamRef.current) {
      void video.play().catch(() => undefined);
      setPhase('live');
    } else {
      void start(facing);
    }
  }, [facing, start]);

  const usePhoto = useCallback(() => {
    if (!still) return;
    onCapture(still);
    onClose();
  }, [still, onCapture, onClose]);

  // Keyboard: Escape closes, Enter performs the primary action of the phase.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key !== 'Enter' || e.repeat) return;
      // Let focused buttons handle Enter natively.
      if (e.target instanceof HTMLButtonElement) return;
      e.preventDefault();
      if (phase === 'consent') allow();
      else if (phase === 'live') capture();
      else if (phase === 'captured') usePhoto();
      else if (phase === 'error') void start(facing);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, phase, allow, capture, usePhoto, start, facing, onClose]);

  if (!open) return null;

  const frame = fitRect(stage.w, stage.h, videoSize.w, videoSize.h);
  const showVideo = phase === 'live' || phase === 'starting' || phase === 'captured';
  const hasFrame = videoSize.w > 0 && (phase === 'live' || phase === 'captured');

  return (
    <div
      className="fixed inset-0 z-50 flex items-stretch justify-center bg-black/45 sm:items-center sm:p-6"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="camera-dialog-title"
        className="fade-in flex h-full w-full flex-col overflow-hidden bg-surface text-[13px] text-ink sm:h-auto sm:max-h-[calc(100vh-48px)] sm:max-w-[760px] sm:rounded-[6px] sm:border sm:border-line sm:shadow-[0_20px_60px_-20px_rgba(0,0,0,0.35)]"
      >
        {/* Header */}
        <div className="flex h-12 shrink-0 items-center justify-between border-b border-line pl-4 pr-2">
          <h2 id="camera-dialog-title" className="text-[15px] font-semibold">
            Camera
          </h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <X {...ICON} />
          </button>
        </div>

        {phase === 'consent' ? (
          <div className="flex flex-1 flex-col justify-between gap-6 p-5 sm:flex-none">
            <div className="space-y-2">
              <p className="font-medium">Use your camera</p>
              <p className="max-w-[46ch] leading-relaxed text-ink-2">
                Camera frames are processed on this device and are never uploaded. Your browser will
                ask for permission next.
              </p>
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" className="btn btn-outline" onClick={onClose}>
                Cancel
              </button>
              <button type="button" className="btn btn-primary" onClick={allow} autoFocus>
                Allow camera
              </button>
            </div>
          </div>
        ) : (
          <>
            {/* Viewfinder */}
            <div className="relative flex min-h-0 flex-1 flex-col bg-black sm:flex-none">
              <div
                ref={stageRef}
                className="relative min-h-[240px] flex-1 overflow-hidden sm:aspect-video sm:flex-none"
              >
                <video
                  ref={videoRef}
                  playsInline
                  muted
                  autoPlay
                  onLoadedMetadata={(e) =>
                    setVideoSize({ w: e.currentTarget.videoWidth, h: e.currentTarget.videoHeight })
                  }
                  onResize={(e) =>
                    setVideoSize({ w: e.currentTarget.videoWidth, h: e.currentTarget.videoHeight })
                  }
                  className="absolute inset-0 h-full w-full object-contain"
                  style={{
                    transform: mirrored ? 'scaleX(-1)' : undefined,
                    visibility: showVideo && phase !== 'captured' ? 'visible' : 'hidden',
                  }}
                />

                {phase === 'captured' && still && (
                  <img
                    src={still}
                    alt="Captured frame"
                    className="absolute inset-0 h-full w-full object-contain"
                  />
                )}

                {showGrid && hasFrame && phase === 'live' && <FramingOverlay rect={frame} />}

                {phase === 'starting' && (
                  <div className="absolute inset-0 flex items-center justify-center text-white/70">
                    Starting camera…
                  </div>
                )}

                {phase === 'error' && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 p-6 text-center">
                    <CameraOff size={20} strokeWidth={1.75} className="text-white/60" />
                    <p className="max-w-[40ch] text-white/80">{error}</p>
                    <button
                      type="button"
                      className="btn border border-white/25 text-white hover:bg-white/10"
                      onClick={() => void start(facing)}
                    >
                      <RefreshCw {...ICON} />
                      Try again
                    </button>
                  </div>
                )}
              </div>

              {/* Camera controls */}
              {phase !== 'captured' && (
                <div className="grid shrink-0 grid-cols-3 items-center px-4 py-3">
                  <div className="flex justify-start">
                    <button
                      type="button"
                      className="icon-btn text-white/70 hover:bg-white/10! hover:text-white! data-[active=true]:bg-white/15! data-[active=true]:text-white!"
                      data-active={showGrid}
                      aria-pressed={showGrid}
                      aria-label="Framing guides"
                      title="Framing guides"
                      onClick={() => setShowGrid((v) => !v)}
                    >
                      <Grid3x3 {...ICON} />
                    </button>
                  </div>
                  <div className="flex justify-center">
                    <button
                      type="button"
                      aria-label="Take photo"
                      title="Take photo (Enter)"
                      disabled={phase !== 'live'}
                      onClick={capture}
                      className="group flex h-14 w-14 items-center justify-center rounded-full border-[3px] border-white transition-opacity disabled:opacity-40"
                    >
                      <span className="block h-[42px] w-[42px] rounded-full bg-white transition-transform duration-100 group-active:scale-90" />
                    </button>
                  </div>
                  <div className="flex justify-end">
                    <button
                      type="button"
                      className="icon-btn text-white/70 hover:bg-white/10! hover:text-white!"
                      aria-label="Switch camera"
                      title={canSwitch ? 'Switch camera' : 'Only one camera available'}
                      disabled={!canSwitch || phase === 'starting'}
                      onClick={switchCamera}
                      style={{ opacity: canSwitch ? 1 : 0.35 }}
                    >
                      <SwitchCamera {...ICON} />
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="flex shrink-0 items-center justify-between gap-3 border-t border-line px-4 py-3">
              {phase === 'captured' ? (
                <>
                  <span className="text-ink-3">
                    {videoSize.w > 0 ? `${videoSize.w} × ${videoSize.h}` : ''}
                  </span>
                  <div className="flex gap-2">
                    <button type="button" className="btn btn-outline" onClick={retake}>
                      Retake
                    </button>
                    <button type="button" className="btn btn-primary" onClick={usePhoto} autoFocus>
                      Use photo
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <span className="text-ink-3">Frames stay on this device.</span>
                  <button type="button" className="btn btn-outline" onClick={onClose}>
                    Cancel
                  </button>
                </>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/** Rule-of-thirds lines plus a centred square target with corner ticks. */
function FramingOverlay({ rect }: { rect: Rect }) {
  const { width: w, height: h } = rect;
  const side = Math.min(w, h) * 0.62;
  const x0 = (w - side) / 2;
  const y0 = (h - side) / 2;
  const x1 = x0 + side;
  const y1 = y0 + side;
  const t = Math.min(18, side * 0.12);
  const ticks = [
    `M${x0} ${y0 + t}V${y0}H${x0 + t}`,
    `M${x1 - t} ${y0}H${x1}V${y0 + t}`,
    `M${x1} ${y1 - t}V${y1}H${x1 - t}`,
    `M${x0 + t} ${y1}H${x0}V${y1 - t}`,
  ].join('');

  return (
    <svg
      className="pointer-events-none absolute"
      style={{ left: rect.left, top: rect.top, width: w, height: h }}
      viewBox={`0 0 ${w} ${h}`}
      aria-hidden="true"
    >
      <g stroke="white" strokeWidth={1} fill="none" shapeRendering="crispEdges">
        <g strokeOpacity={0.35}>
          <line x1={w / 3} y1={0} x2={w / 3} y2={h} />
          <line x1={(2 * w) / 3} y1={0} x2={(2 * w) / 3} y2={h} />
          <line x1={0} y1={h / 3} x2={w} y2={h / 3} />
          <line x1={0} y1={(2 * h) / 3} x2={w} y2={(2 * h) / 3} />
        </g>
        <path d={ticks} strokeOpacity={0.6} />
        <rect x={x0} y={y0} width={side} height={side} strokeOpacity={0.18} />
      </g>
    </svg>
  );
}
