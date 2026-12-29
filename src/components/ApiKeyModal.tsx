import React, { useEffect, useState } from 'react';
import { CheckCircle2, Eye, EyeOff, KeyRound, Loader2, ShieldAlert, Sparkles, Trash2, X } from 'lucide-react';
import {
  detectProviderFromKey,
  getEnvApiKey,
  providerDisplayName,
  testAiConnection,
  type AiConfig,
  type AiProvider
} from '../engine/aiLogoService';

interface ApiKeyModalProps {
  open: boolean;
  config: AiConfig;
  onClose: () => void;
  onSave: (next: AiConfig) => void;
}

const PROVIDERS: { id: AiProvider; label: string; hint: string }[] = [
  { id: 'auto', label: 'Auto', hint: 'Detects Gemini (AIza…), OpenAI (sk-…), Vectorizer.AI (id:secret)' },
  { id: 'gemini', label: 'Gemini', hint: 'Uses Gemini 3 Pro Image & 2.5 Pro SVG vision (AIza…)' },
  { id: 'openai', label: 'OpenAI', hint: 'Uses gpt-image-1 high quality edit & GPT-4.1 SVG architect (sk-…)' },
  { id: 'recraft', label: 'Recraft V3', hint: 'Native vector_illustration logo model' },
  { id: 'vectorizer_ai', label: 'Vectorizer.AI', hint: 'Production raster-to-SVG API (api_id:api_secret)' }
];

export const ApiKeyModal: React.FC<ApiKeyModalProps> = ({ open, config, onClose, onSave }) => {
  const [draft, setDraft] = useState<AiConfig>(config);
  const [showKey, setShowKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; msg: string } | null>(null);

  useEffect(() => {
    if (open) {
      setDraft(config);
      setShowKey(false);
      setTestResult(null);
    }
  }, [open, config]);

  if (!open) return null;

  const envFallback = getEnvApiKey(draft.provider);
  const resolvedProvider = detectProviderFromKey(draft.apiKey || envFallback?.apiKey || '', draft.provider);
  const selectedMeta = PROVIDERS.find(p => p.id === draft.provider) ?? PROVIDERS[0];

  const handleTest = async () => {
    const keyToTest = draft.apiKey.trim() || envFallback?.apiKey || '';
    setTesting(true);
    setTestResult(null);
    const res = await testAiConnection(keyToTest, draft.provider);
    setTesting(false);
    setTestResult({ ok: res.ok, msg: res.message });
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    onSave({
      ...draft,
      apiKey: draft.apiKey.trim(),
      model: draft.model.trim(),
      customPrompt: draft.customPrompt.trim()
    });
    onClose();
  };

  const handleClear = () => {
    const cleared: AiConfig = {
      ...draft,
      apiKey: '',
      model: '',
      customPrompt: ''
    };
    setDraft(cleared);
    onSave(cleared);
    setTestResult(null);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/65 backdrop-blur-[2px]"
      onMouseDown={e => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <form
        onSubmit={handleSave}
        className="w-full max-w-[460px] rounded-[6px] bg-surface border border-line-strong shadow-2xl overflow-hidden text-ink"
      >
        <div className="px-4 py-3 border-b border-line flex items-center justify-between bg-sunken/50">
          <div className="flex items-center gap-2">
            <KeyRound size={15} className="text-accent" />
            <h2 className="text-[13.5px] font-semibold tracking-tight">AI Logo Studio API Key</h2>
          </div>
          <button type="button" onClick={onClose} className="icon-btn w-7 h-7" aria-label="Close modal">
            <X size={15} />
          </button>
        </div>

        <div className="p-4 flex flex-col gap-3.5 text-[12.5px]">
          <p className="text-ink-2 leading-relaxed text-[12px]">
            Connect a vision/vector model API key so <span className="text-ink font-medium">AI Redesign</span> can transform rough hand sketches into studio-grade logos before the local{' '}
            <span className="text-ink font-medium">Potrace Opticurve</span> engine builds clean editable paths.
          </p>

          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between">
              <span className="label">Provider</span>
              <span className="font-mono text-[11px] text-ink-2">
                Active: {providerDisplayName(resolvedProvider)}
              </span>
            </div>
            <div className="seg w-full">
              {PROVIDERS.map(p => (
                <button
                  key={p.id}
                  type="button"
                  data-active={draft.provider === p.id}
                  onClick={() => {
                    setDraft(d => ({ ...d, provider: p.id }));
                    setTestResult(null);
                  }}
                  className="flex-1 text-[11.5px]"
                >
                  {p.label}
                </button>
              ))}
            </div>
            <p className="text-[11px] text-ink-3">{selectedMeta.hint}</p>
          </div>

          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between">
              <label htmlFor="vc-api-key" className="label">
                API Key
              </label>
              {envFallback && !draft.apiKey.trim() && (
                <span className="font-mono text-[10.5px] text-ok">
                  Using VITE env key ({providerDisplayName(envFallback.provider)})
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              <div className="relative flex-1">
                <input
                  id="vc-api-key"
                  type={showKey ? 'text' : 'password'}
                  value={draft.apiKey}
                  onChange={e => {
                    setDraft(d => ({ ...d, apiKey: e.target.value }));
                    setTestResult(null);
                  }}
                  placeholder={
                    draft.provider === 'vectorizer_ai'
                      ? 'api_id:api_secret'
                      : draft.provider === 'openai'
                      ? 'sk-...'
                      : 'AIza... or sk-...'
                  }
                  autoComplete="off"
                  spellCheck={false}
                  className="w-full h-8 pl-2.5 pr-8 rounded-[4px] bg-sunken border border-line-strong text-[12px] font-mono text-ink placeholder:text-ink-3 focus:outline-none focus:border-accent"
                />
                <button
                  type="button"
                  onClick={() => setShowKey(s => !s)}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 text-ink-3 hover:text-ink p-1"
                  title={showKey ? 'Hide API key' : 'Show API key'}
                >
                  {showKey ? <EyeOff size={13.5} /> : <Eye size={13.5} />}
                </button>
              </div>
              <button
                type="button"
                onClick={handleTest}
                disabled={testing || (!draft.apiKey.trim() && !envFallback)}
                className="btn btn-outline h-8 px-2.5 text-[12px]"
              >
                {testing ? <Loader2 size={13} className="animate-spin" /> : 'Verify'}
              </button>
            </div>
            {testResult && (
              <div
                className={`flex items-center gap-1.5 text-[11.5px] px-2.5 py-1.5 rounded-[4px] border ${
                  testResult.ok
                    ? 'border-ok/40 bg-ok/10 text-ok'
                    : 'border-danger/40 bg-danger/10 text-danger'
                }`}
              >
                {testResult.ok ? <CheckCircle2 size={13} /> : <ShieldAlert size={13} />}
                <span>{testResult.msg}</span>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div className="flex flex-col gap-1">
              <label htmlFor="vc-ai-model" className="label">
                Model override (optional)
              </label>
              <input
                id="vc-ai-model"
                type="text"
                value={draft.model}
                onChange={e => setDraft(d => ({ ...d, model: e.target.value }))}
                placeholder={
                  resolvedProvider === 'gemini'
                    ? 'gemini-2.5-flash-image'
                    : resolvedProvider === 'openai'
                    ? 'gpt-image-1 / gpt-4o'
                    : resolvedProvider === 'recraft'
                    ? 'recraftv3'
                    : 'auto'
                }
                className="h-8 px-2.5 rounded-[4px] bg-sunken border border-line text-[12px] font-mono text-ink placeholder:text-ink-3 focus:outline-none focus:border-accent"
              />
            </div>

            <div className="flex flex-col gap-1">
              <label htmlFor="vc-ai-style" className="label">
                Logo style direction
              </label>
              <input
                id="vc-ai-style"
                type="text"
                value={draft.customPrompt}
                onChange={e => setDraft(d => ({ ...d, customPrompt: e.target.value }))}
                placeholder="Minimalist geometric brand mark"
                className="h-8 px-2.5 rounded-[4px] bg-sunken border border-line text-[12px] text-ink placeholder:text-ink-3 focus:outline-none focus:border-accent"
              />
            </div>
          </div>

          <div className="rounded-[4px] bg-sunken/70 border border-line px-2.5 py-2 text-[11px] text-ink-3">
            Stored only in your browser&apos;s <span className="font-mono text-ink-2">localStorage</span> and sent directly to the chosen API provider. Without a key, VectorCraft uses its local Adobe Image Trace–style <span className="font-mono text-ink-2">Potrace Opticurve</span> engine.
          </div>
        </div>

        <div className="px-4 py-2.5 border-t border-line bg-sunken/40 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={handleClear}
            className="btn btn-ghost px-2 text-ink-2 hover:text-danger text-[12px]"
          >
            <Trash2 size={13} />
            <span>Clear</span>
          </button>
          <div className="flex items-center gap-2">
            <button type="button" onClick={onClose} className="btn btn-outline h-8 px-3 text-[12px]">
              Cancel
            </button>
            <button type="submit" className="btn btn-accent h-8 px-3.5 text-[12px]">
              <Sparkles size={13} />
              <span>Save API Key</span>
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};
