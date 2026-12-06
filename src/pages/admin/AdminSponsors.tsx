import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { supabase } from '../../lib/supabase'
import { LOGO_TYPES, logoPath, logoUrl, toLogoBlob, validateLogoFile, validateSponsor } from '../../lib/sponsors'
import { Empty, ErrorNote, InfoNote, Loading } from '../../components/ui'

interface S { id: string; name: string; website: string | null; logo_path: string | null; sort_order: number; is_visible: boolean }
const blank = { name: '', website: '', sort_order: 0, is_visible: true }
const BASE = import.meta.env.VITE_SUPABASE_URL as string

export default function AdminSponsors() {
  const [rows, setRows] = useState<S[] | null>(null); const [msg, setMsg] = useState<string | null>(null); const [info, setInfo] = useState<string | null>(null)
  const [form, setForm] = useState<typeof blank & { id?: string; logo_path?: string | null }>(blank); const [file, setFile] = useState<File | null>(null); const [busy, setBusy] = useState(false)
  const load = useCallback(async () => {
    const { data, error } = await supabase.from('sponsors').select('id, name, website, logo_path, sort_order, is_visible').order('sort_order').order('name')
    if (error) setMsg('Could not load sponsors. Has migration 0010 been applied?'); else setRows(data as S[])
  }, [])
  useEffect(() => { load() }, [load])

  async function save(e: FormEvent) {
    e.preventDefault(); setMsg(null); setInfo(null)
    const errs = validateSponsor(form); if (errs.length) return setMsg(errs.join(' '))
    if (file) { const p = validateLogoFile(file); if (p) return setMsg(p) }
    setBusy(true)
    try {
      const id = form.id ?? crypto.randomUUID(); let path = form.logo_path ?? null
      if (file) {
        const blob = await toLogoBlob(file); const newPath = logoPath(`${id}-${Date.now()}`)
        const up = await supabase.storage.from('sponsor-logos').upload(newPath, blob, { contentType: 'image/webp', cacheControl: '86400', upsert: false })
        if (up.error) throw new Error(up.error.message)
        if (path) await supabase.storage.from('sponsor-logos').remove([path])   // best effort: remove the replaced logo
        path = newPath
      }
      const row = { name: form.name.trim(), website: form.website.trim() || null, sort_order: form.sort_order, is_visible: form.is_visible, logo_path: path }
      const { error } = form.id ? await supabase.from('sponsors').update(row).eq('id', form.id) : await supabase.from('sponsors').insert({ id, ...row })
      if (error) throw new Error(error.message)
      setForm(blank); setFile(null); setInfo('Saved.'); load()
    } catch (err) { setMsg((err as Error).message) } finally { setBusy(false) }
  }
  async function remove(s: S) {
    if (!confirm(`Remove sponsor "${s.name}"? Participants will no longer see it.`)) return
    const { error } = await supabase.from('sponsors').delete().eq('id', s.id)
    if (error) return setMsg(error.message)
    if (s.logo_path) await supabase.storage.from('sponsor-logos').remove([s.logo_path])
    setInfo('Removed.'); load()
  }
  const toggle = async (s: S) => { const { error } = await supabase.from('sponsors').update({ is_visible: !s.is_visible }).eq('id', s.id); if (error) setMsg(error.message); else load() }

  return <>
    <h1 className="font-display text-2xl font-bold">Sponsors</h1>
    <p className="text-sm text-slate-400">Shown to signed-in participants on their dashboard. The section stays hidden while there are no visible sponsors. Logos are shrunk to a small WebP automatically (PNG, JPEG or WebP; no SVG).</p>
    {msg && <div className="mt-3"><ErrorNote msg={msg} /></div>}{info && <div className="mt-3"><InfoNote>{info}</InfoNote></div>}
    <form onSubmit={save} className="card mt-4 grid gap-3 sm:grid-cols-6">
      <label className="text-xs text-slate-400 sm:col-span-2">Name<input className="input mt-1" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} required minLength={2} maxLength={80} /></label>
      <label className="text-xs text-slate-400 sm:col-span-2">Website (https://…)<input className="input mt-1" value={form.website} onChange={e => setForm({ ...form, website: e.target.value })} placeholder="https://example.com" inputMode="url" /></label>
      <label className="text-xs text-slate-400">Order<input className="input mt-1" type="number" value={form.sort_order} onChange={e => setForm({ ...form, sort_order: +e.target.value })} /></label>
      <label className="flex items-end gap-2 text-sm"><input type="checkbox" checked={form.is_visible} onChange={e => setForm({ ...form, is_visible: e.target.checked })} /> Visible</label>
      <label className="text-xs text-slate-400 sm:col-span-4">Logo {form.id && form.logo_path ? '(choose a file only to replace the current one)' : ''}
        <input className="mt-1 block text-sm" type="file" accept={LOGO_TYPES.join(',')} onChange={e => setFile(e.target.files?.[0] ?? null)} /></label>
      <div className="flex items-end gap-2 sm:col-span-2"><button className="btn-primary" disabled={busy}>{busy ? 'Saving…' : form.id ? 'Save changes' : 'Add sponsor'}</button>
        {form.id && <button type="button" className="btn-ghost" onClick={() => { setForm(blank); setFile(null) }}>Cancel</button>}</div></form>
    {!rows ? <div className="mt-4"><Loading /></div> : rows.length === 0 ? <div className="mt-4"><Empty>No sponsors yet. Participants see no sponsor section until you add one.</Empty></div> :
      <ul className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{rows.map(s => <li key={s.id} className="card">
        <div className="flex h-16 items-center">{logoUrl(BASE, s.logo_path) ? <img src={logoUrl(BASE, s.logo_path)!} alt={s.name} className="max-h-16 max-w-[160px] object-contain" /> : <span className="text-xs text-slate-500">No logo</span>}</div>
        <div className="mt-2 font-semibold">{s.name} {!s.is_visible && <span className="text-xs text-amber-300">(hidden)</span>}</div>
        <div className="truncate text-xs text-slate-400">{s.website ?? 'No website'}</div>
        <div className="mt-3 flex flex-wrap gap-2 text-xs"><button className="btn-ghost" onClick={() => { setForm({ id: s.id, name: s.name, website: s.website ?? '', sort_order: s.sort_order, is_visible: s.is_visible, logo_path: s.logo_path }); setFile(null); window.scrollTo({ top: 0 }) }}>Edit</button>
          <button className="btn-ghost" onClick={() => toggle(s)}>{s.is_visible ? 'Hide' : 'Show'}</button><button className="btn-ghost text-red-300" onClick={() => remove(s)}>Remove</button></div></li>)}</ul>}
  </>
}
