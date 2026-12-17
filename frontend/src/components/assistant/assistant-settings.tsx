'use client';

import { useEffect, useMemo, useState } from 'react';
import { KeyRound, Loader2, Plus, Save, Settings2, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input, Label, Select } from '@/components/ui/input';
import { toast } from '@/components/ui/toast';
import { apiRequest } from '@/lib/api';
import type { AiProviderId, AiProviderPreset, AiSettingsResponse } from '@/lib/types';

export type AssistantStyle = 'balanced' | 'concise' | 'detailed';

interface ProviderDraft {
  provider: string;
  name: string;
  protocol: 'openai_compatible' | 'anthropic';
  baseUrl: string;
  apiKey: string;
  model: string;
  enabled: boolean;
  clearKey: boolean;
  configured?: boolean;
  keyUnreadable?: boolean;
  keyHint?: string | null;
  suggestedModels?: string[];
}

interface Props {
  view: AiSettingsResponse | null;
  loading: boolean;
  onUpdated: (view: AiSettingsResponse) => void;
  style?: AssistantStyle;
  onStyleChange?: (style: AssistantStyle) => void;
  businessContext?: boolean;
  onBusinessContextChange?: (value: boolean) => void;
  showAssistantPrefs?: boolean;
}

const FALLBACK_PRESETS: AiProviderPreset[] = [
  { id: 'grok', name: 'Grok (xAI) / Groq', protocol: 'openai_compatible', baseUrl: 'https://api.x.ai/v1', defaultModel: 'grok-3-mini', suggestedModels: ['grok-3-mini','grok-4','openai/gpt-oss-20b','llama-3.3-70b-versatile','llama-3.1-8b-instant'], note: 'Use xAI key, or Groq gsk_ key (auto-detected).' },
  { id: 'openai', name: 'OpenAI', protocol: 'openai_compatible', baseUrl: 'https://api.openai.com/v1', defaultModel: 'gpt-4o-mini', suggestedModels: ['gpt-4o-mini','gpt-4o','gpt-4.1-mini','gpt-4.1'] },
  { id: 'claude', name: 'Claude (Anthropic)', protocol: 'anthropic', baseUrl: 'https://api.anthropic.com', defaultModel: 'claude-3-5-haiku-latest', suggestedModels: ['claude-3-5-haiku-latest','claude-3-5-sonnet-latest'] },
  { id: 'deepseek', name: 'DeepSeek', protocol: 'openai_compatible', baseUrl: 'https://api.deepseek.com', defaultModel: 'deepseek-chat', suggestedModels: ['deepseek-chat','deepseek-reasoner'] },
  { id: 'openrouter', name: 'OpenRouter (many models)', protocol: 'openai_compatible', baseUrl: 'https://openrouter.ai/api/v1', defaultModel: 'openai/gpt-4o-mini', suggestedModels: ['openai/gpt-4o-mini','anthropic/claude-3.5-sonnet','google/gemini-2.0-flash-001'] },
  { id: 'gemini', name: 'Gemini (OpenAI-compatible)', protocol: 'openai_compatible', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', defaultModel: 'gemini-2.0-flash', suggestedModels: ['gemini-2.0-flash','gemini-1.5-pro'] },
  { id: 'custom', name: 'Custom (OpenAI-compatible)', protocol: 'openai_compatible', baseUrl: '', defaultModel: '', suggestedModels: [] }
];

function slugify(v: string) {
  return v.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
}

function modelOptions(draft: ProviderDraft): string[] {
  const base = draft.suggestedModels?.length ? draft.suggestedModels : [];
  return draft.model && !base.includes(draft.model) ? [draft.model, ...base] : base;
}

export function AssistantSettings({ view, loading, onUpdated, style='balanced', onStyleChange, businessContext=true, onBusinessContextChange, showAssistantPrefs=true }: Props) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [defaultProvider, setDefaultProvider] = useState<AiProviderId>('grok');
  const [defaultModel, setDefaultModel] = useState('');
  const [fallbackEnabled, setFallbackEnabled] = useState(true);
  const [monthlyBudgetUsd, setMonthlyBudgetUsd] = useState('0');
  const [drafts, setDrafts] = useState<Record<string, ProviderDraft>>({});
  const [testing, setTesting] = useState<string | null>(null);
  const [testMessage, setTestMessage] = useState<Record<string, string>>({});
  const [newPreset, setNewPreset] = useState('custom');
  const [newName, setNewName] = useState('');
  const [newBaseUrl, setNewBaseUrl] = useState('');
  const [newModel, setNewModel] = useState('');

  const presets = view?.presets?.length ? view.presets : FALLBACK_PRESETS;

  useEffect(() => {
    if (!view) return;
    setDefaultProvider(view.settings.defaultProvider);
    setDefaultModel(view.settings.defaultModel);
    setFallbackEnabled(view.settings.fallbackEnabled);
    setMonthlyBudgetUsd(String(view.settings.monthlyBudgetUsd));
    const next: Record<string, ProviderDraft> = {};
    for (const p of view.providers) {
      next[p.provider] = {
        provider: p.provider,
        name: p.name || p.label || p.provider,
        protocol: p.protocol || 'openai_compatible',
        baseUrl: p.baseUrl || '',
        apiKey: '',
        model: p.model,
        enabled: p.enabled,
        clearKey: false,
        configured: p.configured,
        keyUnreadable: p.keyUnreadable,
        keyHint: p.keyHint,
        suggestedModels: p.suggestedModels ?? []
      };
    }
    setDrafts(next);
  }, [view]);

  const providerList = useMemo(() => Object.values(drafts).sort((a,b)=>a.name.localeCompare(b.name)), [drafts]);
  const selectedDefault = drafts[defaultProvider];

  const setDraft = (id: string, patch: Partial<ProviderDraft>) => {
    setDrafts((cur): Record<string, ProviderDraft> => {
      const prev = cur[id];
      if (!prev) return cur;
      const next: ProviderDraft = { ...prev, ...patch, provider: prev.provider };
      const out: Record<string, ProviderDraft> = { ...cur, [id]: next };
      return out;
    });
  };

  const addProvider = () => {
    const preset = presets.find((p) => p.id === newPreset) ?? presets.find((p)=>p.id==='custom')!;
    const name = (newName || preset.name).trim();
    const id = slugify(newPreset === 'custom' ? name : newPreset === 'grok' || newPreset==='openai'||newPreset==='claude'||newPreset==='deepseek' ? newPreset : name);
    if (!id) { toast.error('Provider name required'); return; }
    const baseUrl = (newBaseUrl || preset.baseUrl).trim();
    const model = (newModel || preset.defaultModel).trim();
    setDrafts((cur) => {
      const next: ProviderDraft = { provider: id, name, protocol: preset.protocol, baseUrl, apiKey: '', model, enabled: true, clearKey: false, configured: false, keyHint: null, suggestedModels: preset.suggestedModels };
      return { ...cur, [id]: next };
    });
    if (!defaultProvider) setDefaultProvider(id);
    if (!defaultModel && model) setDefaultModel(model);
    setNewName(''); setNewBaseUrl(''); setNewModel('');
    toast.success('Provider added', 'Fill API key then Save settings.');
  };

  const save = async () => {
    setSaving(true); setError(null);
    try {
      const nextView = await apiRequest<AiSettingsResponse>('/ai/settings', {
        method: 'PUT',
        body: {
          defaultProvider,
          defaultModel: defaultModel.trim() || undefined,
          fallbackEnabled,
          monthlyBudgetUsd: Number(monthlyBudgetUsd) || 0,
          providers: Object.values(drafts).map((d) => ({
            provider: d.provider,
            name: d.name,
            protocol: d.protocol,
            baseUrl: d.baseUrl || null,
            apiKey: d.apiKey.trim() || undefined,
            clearKey: d.clearKey || undefined,
            model: d.model.trim() || null,
            enabled: d.enabled
          }))
        }
      });
      onUpdated(nextView);
      toast.success('Chatbot settings saved', 'API keys are encrypted and never shown again.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save settings');
    } finally { setSaving(false); }
  };

  const test = async (provider: string) => {
    setTesting(provider); setTestMessage((c) => ({ ...c, [provider]: '' }));
    try {
      const result = await apiRequest<{ ok: boolean; message: string; latencyMs?: number; errorCode?: string }>(`/ai/providers/${provider}/test`, { method: 'POST' });
      setTestMessage((c) => ({ ...c, [provider]: result.ok ? `Connected (${result.latencyMs ?? 0}ms)` : `${result.errorCode ?? 'ERROR'}: ${result.message}` }));
      if (result.ok) toast.success(`${drafts[provider]?.name || provider} connected`);
      else toast.error(`${drafts[provider]?.name || provider} test failed`, result.message);
    } catch (err) {
      setTestMessage((c) => ({ ...c, [provider]: err instanceof Error ? err.message : 'Connection failed' }));
    } finally { setTesting(null); }
  };

  if (loading) {
    return <div className="rounded-3xl border border-[#f0e4d6] bg-white/80 p-4"><div className="space-y-2">{[0,1,2,3].map((i)=><div key={i} className="h-10 animate-pulse rounded-xl bg-[#f5ece1]"/>)}</div></div>;
  }
  if (!view) return null;

  return (
    <div className="rounded-3xl border border-[#f0e4d6] bg-white/80 p-4">
      <div className="flex items-center gap-2">
        <span className="rounded-xl bg-[#fff1dd] p-1.5 text-[#d98200]"><Settings2 size={15} /></span>
        <div>
          <p className="text-sm font-semibold text-[#2f2520]">AI Settings</p>
          <p className="text-[10px] text-[#8a7463]">Choose provider/model, add custom LLMs, test and save.</p>
        </div>
      </div>

      {error && <p className="mt-3 rounded-xl bg-[#fbecef] px-3 py-2 text-[11px] font-medium text-berry">{error}</p>}

      <div className="mt-4 space-y-3">
        <div>
          <Label htmlFor="ai-provider-select" className="text-[11px] text-[#6f6055]">Default Provider</Label>
          <Select id="ai-provider-select" value={defaultProvider} onChange={(e) => {
            const next = e.target.value; setDefaultProvider(next);
            const d = drafts[next]; if (d?.model) setDefaultModel(d.model);
          }} className="mt-1 h-10 rounded-xl border-[#eadfce] bg-white text-xs">
            {providerList.map((p) => <option key={p.provider} value={p.provider}>{p.name}</option>)}
          </Select>
        </div>
        <div>
          <Label htmlFor="ai-model-select" className="text-[11px] text-[#6f6055]">Default Model</Label>
          <Select id="ai-model-select" value={defaultModel} onChange={(e)=>setDefaultModel(e.target.value)} className="mt-1 h-10 rounded-xl border-[#eadfce] bg-white text-xs">
            {modelOptions(selectedDefault ?? { provider: defaultProvider, name:'', protocol:'openai_compatible', baseUrl:'', apiKey:'', model: defaultModel, enabled:true, clearKey:false, suggestedModels: presets.find(p=>p.id===defaultProvider)?.suggestedModels || [] }).map((m)=><option key={m} value={m}>{m}</option>)}
          </Select>
          <Input value={defaultModel} onChange={(e)=>setDefaultModel(e.target.value)} placeholder="Or type model id" className="mt-2 h-9 rounded-xl border-[#eadfce] bg-white text-xs" />
        </div>
        {showAssistantPrefs && (
          <>
            <div>
              <Label htmlFor="ai-style-select" className="text-[11px] text-[#6f6055]">Response Style</Label>
              <Select id="ai-style-select" value={style} onChange={(e)=>onStyleChange?.(e.target.value as AssistantStyle)} className="mt-1 h-10 rounded-xl border-[#eadfce] bg-white text-xs">
                <option value="balanced">Balanced</option><option value="concise">Concise</option><option value="detailed">Detailed</option>
              </Select>
            </div>
            <div className="flex items-center justify-between gap-3 rounded-2xl border border-[#f0e4d6] bg-white/70 px-3 py-2.5">
              <div><p className="text-xs font-semibold text-[#2f2520]">Enable Business Context</p><p className="text-[10px] text-[#8a7463]">Use your business data for better answers</p></div>
              <button type="button" role="switch" aria-checked={businessContext} onClick={()=>onBusinessContextChange?.(!businessContext)} className={`relative h-6 w-11 shrink-0 rounded-full transition ${businessContext ? 'bg-[#f59e0b]' : 'bg-[#dccfbf]'}`}>
                <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition ${businessContext ? 'left-[22px]' : 'left-0.5'}`} />
              </button>
            </div>
          </>
        )}
        <div className="flex items-center justify-between gap-3 rounded-2xl border border-[#f0e4d6] bg-white/70 px-3 py-2.5">
          <div><p className="text-xs font-semibold text-[#2f2520]">Automatic fallback</p><p className="text-[10px] text-[#8a7463]">Try next enabled provider on failure</p></div>
          <button type="button" onClick={()=>setFallbackEnabled(v=>!v)} className={`rounded-full px-3 py-1 text-[10px] font-semibold ${fallbackEnabled ? 'bg-[#e8f5e9] text-[#2f8a43]' : 'bg-[#f1ebe4] text-[#8a7463]'}`}>{fallbackEnabled ? 'ON' : 'OFF'}</button>
        </div>
        <div>
          <Label className="text-[11px] text-[#6f6055]">Monthly spending limit (USD)</Label>
          <Input type="number" min={0} step="0.01" value={monthlyBudgetUsd} onChange={(e)=>setMonthlyBudgetUsd(e.target.value)} className="mt-1 h-9 rounded-xl border-[#eadfce] bg-white text-xs" />
          <p className="mt-1 text-[10px] text-[#8a7463]">0 means no limit. Enforced before AI calls.</p>
        </div>
      </div>

      <div className="mt-5">
        <div className="flex items-center justify-between"><p className="text-xs font-semibold text-[#2f2520]">Provider connections</p><span className="text-[10px] text-[#8a7463]">Keys encrypted on server</span></div>
        <div className="mt-3 space-y-2.5">
          {providerList.map((draft) => {
            const configured = Boolean(draft.configured) && !draft.clearKey;
            return (
              <div key={draft.provider} className="rounded-2xl border border-[#f0e4d6] bg-white p-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="rounded-lg bg-[#fff1dd] p-1.5 text-[#d98200]"><KeyRound size={13} /></span>
                    <div>
                      <p className="text-[11px] font-semibold text-[#2f2520]">{draft.name}</p>
                      <p className="text-[9px] text-[#8a7463]">{draft.protocol === 'anthropic' ? 'Anthropic' : 'OpenAI-compatible'}{draft.baseUrl ? ` · ${draft.baseUrl}` : ''}</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {draft.clearKey ? <Badge variant="warning">Remove key on save</Badge> : <Badge variant={configured ? 'success' : draft.keyUnreadable ? 'warning' : 'default'}>{configured ? 'Saved' : draft.keyUnreadable ? 'Enter key again' : 'No key'}</Badge>}
                    <button type="button" onClick={()=>setDraft(draft.provider,{enabled:!draft.enabled})} className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${draft.enabled ? 'bg-[#e8f5e9] text-[#2f8a43]' : 'bg-[#f1ebe4] text-[#8a7463]'}`}>{draft.enabled ? 'ON' : 'OFF'}</button>
                  </div>
                </div>
                <div className="mt-2 space-y-2">
                  <input type="password" autoComplete="off" value={draft.apiKey} onChange={(e)=>{ const v=e.target.value; setDraft(draft.provider,{apiKey:v, clearKey: v ? false : draft.clearKey}); }} placeholder={configured ? `Saved key ${draft.keyHint ?? ''} — paste new key to replace` : draft.keyUnreadable ? 'This server cannot read the saved key — paste it again' : 'Paste API key'} className="h-9 w-full rounded-xl border border-[#eadfce] bg-[#fffdfa] px-2.5 text-[11px] text-[#2f2520] outline-none focus:border-[#f59e0b]" />
                  <div className="grid gap-2 sm:grid-cols-2">
                    <Input value={draft.model} onChange={(e)=>{ setDraft(draft.provider,{model:e.target.value}); if (draft.provider===defaultProvider) setDefaultModel(e.target.value); }} placeholder="Model id (e.g. gpt-4o-mini)" className="h-9 rounded-xl border-[#eadfce] bg-white text-xs" />
                    <Input value={draft.baseUrl} onChange={(e)=>setDraft(draft.provider,{baseUrl:e.target.value})} placeholder="Base URL (https://...)" className="h-9 rounded-xl border-[#eadfce] bg-white text-xs" />
                  </div>
                  {modelOptions(draft).length > 0 && (
                    <select value={draft.model} onChange={(e)=>{ setDraft(draft.provider,{model:e.target.value}); if(draft.provider===defaultProvider) setDefaultModel(e.target.value); }} className="h-9 w-full rounded-xl border border-[#eadfce] bg-white px-2 text-[11px]">
                      {modelOptions(draft).map((m)=><option key={m} value={m}>{m}</option>)}
                    </select>
                  )}
                  <div className="flex items-center gap-2">
                    <button type="button" onClick={()=>void test(draft.provider)} disabled={testing===draft.provider || (!configured && !draft.apiKey.trim())} className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#eadfce] bg-white px-2.5 text-[10px] font-semibold text-[#6f4e37] hover:bg-[#fff7ec] disabled:opacity-50">
                      {testing===draft.provider ? <Loader2 size={12} className="animate-spin" /> : null}{testing===draft.provider ? 'Testing...' : 'Test'}
                    </button>
                    {configured && !draft.clearKey && <button type="button" onClick={()=>setDraft(draft.provider,{clearKey:true, apiKey:''})} className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#f2d6d9] bg-white px-2.5 text-[10px] font-semibold text-berry hover:bg-[#fff5f6]"><Trash2 size={12}/>Remove key</button>}
                    {draft.clearKey && <button type="button" onClick={()=>setDraft(draft.provider,{clearKey:false})} className="text-[10px] font-semibold text-[#8a7463] underline">Undo</button>}
                    {(() => { const msg = testMessage[draft.provider]; return msg ? <span className={`text-[10px] ${msg.startsWith('Connected') ? 'text-[#2f8a43]' : 'text-berry'}`}>{msg}</span> : null; })()}
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        <div className="mt-4 rounded-2xl border border-dashed border-[#eadfce] bg-[#fffaf4] p-3">
          <p className="text-[11px] font-semibold text-[#2f2520]">Add / configure LLM provider</p>
          <p className="mt-0.5 text-[10px] text-[#8a7463]">Pick a preset or add custom OpenAI-compatible provider (name, base URL, key, model).</p>
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            <Select value={newPreset} onChange={(e)=>{ setNewPreset(e.target.value); const p=presets.find(x=>x.id===e.target.value); if(p){ setNewName(p.id==='custom'?'':p.name); setNewBaseUrl(p.baseUrl); setNewModel(p.defaultModel);} }} className="h-9 rounded-xl border-[#eadfce] bg-white text-xs">
              {presets.map((p)=><option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
            <Input value={newName} onChange={(e)=>setNewName(e.target.value)} placeholder="Provider name (for custom)" className="h-9 rounded-xl border-[#eadfce] bg-white text-xs" />
            <Input value={newBaseUrl} onChange={(e)=>setNewBaseUrl(e.target.value)} placeholder="Base URL https://..." className="h-9 rounded-xl border-[#eadfce] bg-white text-xs" />
            <Input value={newModel} onChange={(e)=>setNewModel(e.target.value)} placeholder="Model id" className="h-9 rounded-xl border-[#eadfce] bg-white text-xs" />
          </div>
          <button type="button" onClick={addProvider} className="mt-2 inline-flex h-8 items-center gap-1 rounded-lg border border-[#eadfce] bg-white px-2.5 text-[10px] font-semibold text-[#6f4e37] hover:bg-[#fff7ec]"><Plus size={12}/>Add provider</button>
        </div>

        <Button onClick={()=>void save()} disabled={saving} className="mt-4 h-10 w-full rounded-xl bg-[#f59e0b] text-white hover:bg-[#e08e00]">
          {saving ? <Loader2 size={14} className="mr-1.5 animate-spin" /> : <Save size={14} className="mr-1.5" />}
          {saving ? 'Saving...' : 'Save settings'}
        </Button>
        <p className="mt-2 text-center text-[10px] text-[#8a7463]">Custom providers must be OpenAI-compatible or Anthropic. URLs are validated (no local/private hosts).</p>
      </div>
    </div>
  );
}
