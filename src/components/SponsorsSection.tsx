import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { logoUrl, safeHttpsUrl } from '../lib/sponsors'

interface S { id: string; name: string; website: string | null; logo_path: string | null }
/** Shown to signed-in participants. Renders NOTHING until at least one visible sponsor exists (or if the list cannot be loaded). */
export default function SponsorsSection() {
  const [list, setList] = useState<S[]>([])
  useEffect(() => {
    supabase.from('sponsors').select('id, name, website, logo_path').eq('is_visible', true).order('sort_order').order('name').limit(50)
      .then(({ data, error }) => { if (!error && data) setList(data as S[]) }, () => undefined)
  }, [])
  if (list.length === 0) return null
  const base = import.meta.env.VITE_SUPABASE_URL as string
  return <section className="mt-8" aria-label="Sponsors">
    <h2 className="font-display text-sm font-semibold uppercase tracking-wide text-slate-400">Our sponsors</h2>
    <ul className="mt-3 flex flex-wrap items-center gap-4">{list.map(s => {
      const img = logoUrl(base, s.logo_path), href = safeHttpsUrl(s.website)
      const body = <>{img ? <img src={img} alt={s.name} loading="lazy" className="max-h-16 max-w-[160px] object-contain" /> : <span className="font-semibold">{s.name}</span>}</>
      return <li key={s.id} className="card flex items-center justify-center px-4 py-3">
        {href ? <a href={href} target="_blank" rel="noopener noreferrer nofollow" title={s.name}>{body}</a> : body}</li>
    })}</ul></section>
}
