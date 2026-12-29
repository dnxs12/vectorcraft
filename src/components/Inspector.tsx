import React, { useState } from 'react';
import { ChevronDown, ChevronUp, KeyRound, Pipette, RotateCcw, Wand2 } from 'lucide-react';
import { rgbToHex } from '../engine/color';
import { SWATCH_PRESETS, type SwatchPreset } from '../engine/render';
import type { AiConfig } from '../engine/aiLogoService';
import {
  QUALITY_PRESETS,
  type EngineSettings,
  type LineMode,
  type LogoDoc,
  type LogoStyle,
  type QualityPresetId,
  type RenderOptions,
  type SymmetryMode,
  type TopologyMode
} from '../engine/types';

interface InspectorProps {
  doc: LogoDoc | null;
  settings: EngineSettings;
  onChangeSettings: (patch: Partial<EngineSettings>) => void;
  onSelectPreset: (preset: QualityPresetId) => void;
  onResetSettings: () => void;
  renderOpts: RenderOptions;
  onChangeRender: (patch: Partial<RenderOptions>) => void;
  onChangeLayerColor: (layerId: string, hex: string) => void;
  onApplyPresetPalette: (preset: SwatchPreset) => void;
  onInvertColors: () => void;
  onResetColors: () => void;
  eyedropper: boolean;
  onToggleEyedropper: () => void;
  aiConfig: AiConfig;
  aiProviderLabel: string | null;
  aiActive: boolean;
  busy: boolean;
  onChangeAiConfig: (patch: Partial<AiConfig>) => void;
  onOpenApiKey: () => void;
  onRunAiLogo: () => void;
  onRevertAiLogo: () => void;
}

const SliderRow: React.FC<{
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  suffix?: string;
  onChange: (v: number) => void;
}> = ({ label, value, min, max, step = 1, suffix = '', onChange }) => {
  const pct = ((value - min) / (max - min)) * 100;
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between text-[12.5px]">
        <span className="text-ink-2">{label}</span>
        <span className="font-mono text-[11.5px] text-ink">
          {value}
          {suffix}
        </span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        style={{ '--fill': `${pct}%` } as React.CSSProperties}
        onChange={e => onChange(Number(e.target.value))}
        className="range"
      />
    </div>
  );
};

const SwitchRow: React.FC<{
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}> = ({ label, hint, checked, onChange }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    onClick={() => onChange(!checked)}
    className="w-full flex items-center justify-between gap-3 py-1 text-left group"
  >
    <div className="min-w-0">
      <div className="text-[12.5px] text-ink group-hover:text-ink">{label}</div>
      {hint && <div className="text-[11px] text-ink-3 leading-tight mt-0.5">{hint}</div>}
    </div>
    <span className="switch" data-checked={checked}>
      <span className="switch-thumb" />
    </span>
  </button>
);

export const Inspector: React.FC<InspectorProps> = ({
  doc,
  settings,
  onChangeSettings,
  onSelectPreset,
  onResetSettings,
  renderOpts,
  onChangeRender,
  onChangeLayerColor,
  onApplyPresetPalette,
  onInvertColors,
  onResetColors,
  eyedropper,
  onToggleEyedropper,
  aiConfig,
  aiProviderLabel,
  aiActive,
  busy,
  onChangeAiConfig,
  onOpenApiKey,
  onRunAiLogo,
  onRevertAiLogo
}) => {
  const [mobileTab, setMobileTab] = useState<'pipeline' | 'finish' | 'geometry'>('pipeline');
  const [mobileOpen, setMobileOpen] = useState(true);

  const totalArea = doc ? doc.layers.reduce((s, l) => s + l.area, 0) || 1 : 1;

  const styles: { id: LogoStyle; label: string }[] = [
    { id: 'flat', label: 'Solid' },
    { id: 'outline', label: 'Outline' },
    { id: 'emblem', label: 'Emblem' },
    { id: 'silhouette', label: 'Stamp' }
  ];

  const colorCounts: { val: number; label: string }[] = [
    { val: 0, label: 'Auto' },
    { val: 4, label: '4' },
    { val: 6, label: '6' },
    { val: 8, label: '8' },
    { val: 12, label: '12' },
    { val: 16, label: '16' },
    { val: 24, label: '24' }
  ];

  const toggleMonochrome = (next: boolean) => {
    onChangeSettings({ monochrome: next });
    onChangeRender({ monochrome: next });
  };

  const toggleInvertMono = (invert: boolean) => {
    onChangeSettings({ invertMono: invert });
    onChangeRender({ invertMono: invert });
  };

  return (
    <aside className="w-full lg:w-[332px] shrink-0 bg-surface border-t lg:border-t-0 lg:border-l border-line flex flex-col max-h-[54vh] lg:max-h-none lg:h-full select-none">

      {/* Mobile drawer header + tabs */}
      <div className="lg:hidden flex items-center justify-between px-3 py-2 border-b border-line bg-surface shrink-0">
        <div className="seg flex-1 mr-2">
          <button
            type="button"
            data-active={mobileTab === 'pipeline'}
            onClick={() => { setMobileTab('pipeline'); setMobileOpen(true); }}
          >
            Logo &amp; B/W
          </button>
          <button
            type="button"
            data-active={mobileTab === 'finish'}
            onClick={() => { setMobileTab('finish'); setMobileOpen(true); }}
          >
            Finish
          </button>
          <button
            type="button"
            data-active={mobileTab === 'geometry'}
            onClick={() => { setMobileTab('geometry'); setMobileOpen(true); }}
          >
            Geometry
          </button>
        </div>
        <button
          type="button"
          onClick={() => setMobileOpen(o => !o)}
          className="icon-btn w-8 h-8"
          aria-label={mobileOpen ? 'Collapse controls' : 'Expand controls'}
        >
          {mobileOpen ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
        </button>
      </div>

      <div className={`${mobileOpen ? 'flex' : 'hidden'} lg:flex flex-col flex-1 overflow-y-auto scroll-thin divide-y divide-line`}>

        {/* ─── 1. LOGO PIPELINE & AI STUDIO ────────────────────── */}
        <section className={`${mobileTab !== 'pipeline' ? 'hidden lg:flex' : 'flex'} p-4 flex-col gap-3`}>
          {/* AI Logo Studio (API Key) card */}
          <div className="p-2.5 rounded-[5px] bg-sunken/80 border border-line flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="label flex items-center gap-1.5">
                <span className={`w-1.5 h-1.5 rounded-full ${aiProviderLabel ? 'bg-ok' : 'bg-ink-3'}`} />
                <span>AI Logo Studio</span>
              </span>
              <button
                type="button"
                onClick={onOpenApiKey}
                className="text-[11px] font-mono text-ink-2 hover:text-ink flex items-center gap-1"
              >
                <KeyRound size={11} />
                <span>{aiProviderLabel ?? 'Connect Key'}</span>
              </button>
            </div>
            <input
              type="text"
              value={aiConfig.customPrompt}
              onChange={e => onChangeAiConfig({ customPrompt: e.target.value })}
              placeholder="Optional direction (e.g. sharp Swiss emblem)…"
              className="h-7 px-2 rounded-[4px] bg-surface border border-line text-[11.5px] text-ink placeholder:text-ink-3 focus:outline-none focus:border-accent"
            />
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={busy}
                onClick={aiProviderLabel ? onRunAiLogo : onOpenApiKey}
                className="btn btn-accent h-7 flex-1 text-[11.5px] px-2.5"
              >
                <Wand2 size={12.5} />
                <span>{aiProviderLabel ? (aiActive ? 'Regenerate AI Logo' : 'Generate AI Pro Logo') : 'Set API Key for AI'}</span>
              </button>
              {aiActive && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={onRevertAiLogo}
                  className="btn btn-outline h-7 px-2 text-[11.5px]"
                  title="Revert to original uploaded sketch"
                >
                  <RotateCcw size={12} />
                </button>
              )}
            </div>
          </div>

          <div className="flex flex-col gap-1.5 pt-0.5">
            <div className="flex items-center justify-between">
              <span className="label">Quality preset</span>
              <span className="font-mono text-[11px] text-ok">Sub-px Potrace</span>
            </div>
            <div className="seg">
              {QUALITY_PRESETS.map(p => (
                <button
                  key={p.id}
                  type="button"
                  data-active={(settings.preset ?? (settings.mode === 'logo' ? 'logo' : 'illustration')) === p.id}
                  onClick={() => onSelectPreset(p.id)}
                  title={p.description}
                >
                  {p.id === 'logo' ? 'Logo / Line' : 'Illustration'}
                </button>
              ))}
            </div>
          </div>

          <SwitchRow
            label="Isolate single logo"
            hint="Auto-detects & zooms to one logo (off = vectorise whole image)"
            checked={settings.autoIsolateSign}
            onChange={v => onChangeSettings({ autoIsolateSign: v })}
          />

          <SwitchRow
            label="Perfect into pro logo"
            hint="Normalises stroke weight, snaps primitives & tangents"
            checked={settings.perfectLogo}
            onChange={v => onChangeSettings({ perfectLogo: v })}
          />

          <SwitchRow
            label="Flatten paper lighting"
            hint="Removes uneven camera shadows & gradients"
            checked={settings.flattenLighting}
            onChange={v => onChangeSettings({ flattenLighting: v })}
          />

          <SwitchRow
            label="Transparent background"
            hint="Isolate mark onto alpha canvas"
            checked={settings.removeBackground && !renderOpts.solidBackdrop}
            onChange={v => {
              onChangeSettings({ removeBackground: v });
              onChangeRender({ solidBackdrop: !v });
            }}
          />

          <div className="pt-1 border-t border-line/70 flex flex-col gap-2.5">
            <SwitchRow
              label="Black & White only"
              hint="Pure #000000 and #FFFFFF logo output"
              checked={settings.monochrome}
              onChange={toggleMonochrome}
            />

            {settings.monochrome ? (
              <div className="flex flex-col gap-2">
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => toggleInvertMono(false)}
                    className={`h-8 px-2.5 rounded-[4px] border text-[12px] font-medium flex items-center justify-between transition-colors ${
                      !settings.invertMono
                        ? 'border-ink bg-sunken text-ink'
                        : 'border-line bg-surface text-ink-2 hover:text-ink'
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      <span className="w-3.5 h-3.5 rounded-full bg-black border border-white/30" />
                      <span>Black mark</span>
                    </span>
                    <span className="font-mono text-[10.5px] text-ink-3">#000</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => toggleInvertMono(true)}
                    className={`h-8 px-2.5 rounded-[4px] border text-[12px] font-medium flex items-center justify-between transition-colors ${
                      settings.invertMono
                        ? 'border-ink bg-sunken text-ink'
                        : 'border-line bg-surface text-ink-2 hover:text-ink'
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      <span className="w-3.5 h-3.5 rounded-full bg-white border border-black/30" />
                      <span>White mark</span>
                    </span>
                    <span className="font-mono text-[10.5px] text-ink-3">#FFF</span>
                  </button>
                </div>

                <SwitchRow
                  label={settings.invertMono ? 'Fill black card behind mark' : 'Fill white card behind mark'}
                  checked={renderOpts.solidBackdrop}
                  onChange={v => onChangeRender({ solidBackdrop: v })}
                />
              </div>
            ) : (
              /* Multi-colour controls when B&W lock is turned off */
              <div className="flex flex-col gap-2.5 pt-1">
                <div className="flex items-center justify-between">
                  <span className="text-[12px] text-ink-2">Colour layers</span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={onToggleEyedropper}
                      data-active={eyedropper}
                      className="icon-btn w-6 h-6"
                      title="Sample colour from canvas"
                    >
                      <Pipette size={13} />
                    </button>
                    <button
                      type="button"
                      onClick={onInvertColors}
                      className="text-[11px] text-ink-2 hover:text-ink px-1.5 py-0.5 rounded hover:bg-sunken"
                    >
                      Invert
                    </button>
                    <button
                      type="button"
                      onClick={onResetColors}
                      className="icon-btn w-6 h-6"
                      title="Reset colours"
                    >
                      <RotateCcw size={12} />
                    </button>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 pt-0.5">
                  <span className="text-[12px] text-ink-2">Layer topology</span>
                  <div className="seg">
                    {(
                      [
                        ['stacked', 'Stacked'],
                        ['cutout', 'Cutout']
                      ] as [TopologyMode, string][]
                    ).map(([id, lbl]) => (
                      <button
                        key={id}
                        type="button"
                        data-active={(settings.topology ?? 'stacked') === id}
                        onClick={() => onChangeSettings({ topology: id })}
                        title={
                          id === 'stacked'
                            ? 'VTracer-style stacked layers — zero hairline gaps between adjacent colours'
                            : 'Non-overlapping exclusive paths for vinyl / laser cutting'
                        }
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-7 gap-1">
                  {colorCounts.map(c => {
                    const active = settings.colors === c.val;
                    return (
                      <button
                        key={c.val}
                        type="button"
                        onClick={() => onChangeSettings({ colors: c.val })}
                        className={`h-7 rounded-[5px] text-[11.5px] font-mono border transition-colors ${
                          active
                            ? 'bg-ink text-canvas border-ink font-medium'
                            : 'bg-sunken text-ink-2 border-transparent hover:text-ink'
                        }`}
                      >
                        {c.label}
                      </button>
                    );
                  })}
                </div>

                {doc && doc.layers.length > 0 && (
                  <div className="flex flex-col gap-1.5">
                    {doc.layers.map((layer, idx) => {
                      const hex = renderOpts.colors[layer.id] ?? rgbToHex(layer.color);
                      const share = Math.max(1, Math.round((layer.area / totalArea) * 100));
                      return (
                        <div
                          key={layer.id}
                          className="flex items-center gap-2 px-2 py-1.5 rounded-[4px] bg-sunken border border-line"
                        >
                          <label
                            className="relative w-5 h-5 rounded-[4px] border border-white/20 overflow-hidden shrink-0 cursor-pointer"
                            style={{ backgroundColor: hex }}
                          >
                            <input
                              type="color"
                              value={hex}
                              onChange={e => onChangeLayerColor(layer.id, e.target.value)}
                              className="opacity-0 absolute inset-0 w-full h-full cursor-pointer"
                            />
                          </label>
                          <input
                            type="text"
                            value={hex.toUpperCase()}
                            maxLength={7}
                            onChange={e => {
                              const v = e.target.value;
                              if (/^#[0-9a-fA-F]{6}$/.test(v)) onChangeLayerColor(layer.id, v.toLowerCase());
                            }}
                            className="w-20 bg-transparent font-mono text-[12px] text-ink focus:outline-none"
                            aria-label={`Layer ${idx + 1} hex`}
                          />
                          <span className="ml-auto font-mono text-[11px] text-ink-3">{share}%</span>
                        </div>
                      );
                    })}
                  </div>
                )}

                <div className="grid grid-cols-2 gap-1.5 pt-1">
                  {SWATCH_PRESETS.map(p => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => onApplyPresetPalette(p)}
                      className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-[4px] border border-line hover:border-line-strong bg-surface text-left transition-colors"
                    >
                      <span className="text-[11.5px] text-ink truncate">{p.name}</span>
                      <span className="flex items-center -space-x-1 shrink-0">
                        {p.colors.map((c, i) => (
                          <span
                            key={i}
                            style={{ backgroundColor: c }}
                            className="w-3 h-3 rounded-full border border-line"
                          />
                        ))}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </section>

        {/* ─── 2. LOGO FINISH & FRAMING ────────────────────────── */}
        <section className={`${mobileTab !== 'finish' ? 'hidden lg:flex' : 'flex'} p-4 flex-col gap-3`}>
          <div className="flex items-center justify-between">
            <span className="label">Logo style</span>
            <button
              type="button"
              onClick={() =>
                onChangeRender({
                  padding: renderOpts.padding === null ? 0.1 : null
                })
              }
              className="text-[11.5px] font-mono text-ink-2 hover:text-ink"
              title="Toggle auto-centered square logo artboard"
            >
              {renderOpts.padding !== null ? 'Artboard: Centered' : 'Artboard: Full'}
            </button>
          </div>

          <div className="seg">
            {styles.map(s => (
              <button
                key={s.id}
                type="button"
                data-active={renderOpts.style === s.id}
                onClick={() => onChangeRender({ style: s.id })}
              >
                {s.label}
              </button>
            ))}
          </div>

          {renderOpts.style === 'emblem' && (
            <div className="flex items-center justify-between gap-2 pt-1">
              <span className="text-[12.5px] text-ink-2">Badge frame</span>
              <div className="seg">
                {(['circle', 'rounded', 'shield'] as const).map(sh => (
                  <button
                    key={sh}
                    type="button"
                    data-active={(renderOpts.emblemShape ?? 'circle') === sh}
                    onClick={() => onChangeRender({ emblemShape: sh })}
                    className="capitalize"
                  >
                    {sh}
                  </button>
                ))}
              </div>
            </div>
          )}

          <SliderRow
            label="Corner rounding"
            value={renderOpts.cornerRounding}
            min={0}
            max={100}
            suffix="%"
            onChange={v => onChangeRender({ cornerRounding: v })}
          />

          <SliderRow
            label="Stroke weight"
            value={Math.round(renderOpts.strokeScale * 100)}
            min={40}
            max={250}
            step={5}
            suffix="%"
            onChange={v => onChangeRender({ strokeScale: v / 100 })}
          />
        </section>

        {/* ─── 3. GEOMETRY & CURVE ENGINE ──────────────────────── */}
        <section className={`${mobileTab !== 'geometry' ? 'hidden lg:flex' : 'flex'} p-4 flex-col gap-3.5`}>
          <div className="flex items-center justify-between">
            <span className="label">Geometry tuning</span>
            <button
              type="button"
              onClick={onResetSettings}
              className="text-[11.5px] text-ink-2 hover:text-ink"
            >
              Reset defaults
            </button>
          </div>

          <SliderRow
            label="Primitive snapping"
            value={settings.geometry}
            min={0}
            max={100}
            suffix="%"
            onChange={v => onChangeSettings({ geometry: v })}
          />

          <SliderRow
            label="Curve smoothness"
            value={settings.smoothness}
            min={0}
            max={100}
            suffix="%"
            onChange={v => onChangeSettings({ smoothness: v })}
          />

          <SliderRow
            label="Corner sensitivity"
            value={settings.corners}
            min={0}
            max={100}
            suffix="%"
            onChange={v => onChangeSettings({ corners: v })}
          />

          <SliderRow
            label="Edge-preserving denoise"
            value={settings.denoise ?? 25}
            min={0}
            max={100}
            suffix="%"
            onChange={v => onChangeSettings({ denoise: v })}
          />

          <SliderRow
            label="Sign detail threshold"
            value={settings.detail}
            min={10}
            max={95}
            suffix="%"
            onChange={v => onChangeSettings({ detail: v })}
          />

          <div className="flex flex-col gap-1.5">
            <span className="text-[12.5px] text-ink-2">Symmetry</span>
            <div className="seg">
              {(
                [
                  ['auto', 'Auto'],
                  ['off', 'Off'],
                  ['vertical', 'Vert'],
                  ['horizontal', 'Horiz'],
                  ['both', '4-way']
                ] as [SymmetryMode, string][]
              ).map(([id, lbl]) => (
                <button
                  key={id}
                  type="button"
                  data-active={settings.symmetry === id}
                  onClick={() => onChangeSettings({ symmetry: id })}
                >
                  {lbl}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-[12.5px] text-ink-2">Path construction</span>
            <div className="seg">
              {(
                [
                  ['auto', 'Auto'],
                  ['fill', 'Filled'],
                  ['stroke', 'Centre-line']
                ] as [LineMode, string][]
              ).map(([id, lbl]) => (
                <button
                  key={id}
                  type="button"
                  data-active={settings.lineMode === id}
                  onClick={() => onChangeSettings({ lineMode: id })}
                >
                  {lbl}
                </button>
              ))}
            </div>
          </div>
        </section>

      </div>
    </aside>
  );
};
