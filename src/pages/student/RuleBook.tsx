import { useEffect, useState } from 'react'
import { supabase } from '../../lib/supabase'
import { Empty, ErrorNote, Loading, fmt } from '../../components/ui'
import { LANG_LABEL, LANGS } from '../../lib/starters'

interface Cfg { name: string; rules: string; starts_at: string | null; ends_at: string | null; submissions_open: boolean; wrong_penalty_points: number; daily_run_cap: number; daily_submit_cap: number }
const COLS = 'name, rules, starts_at, ends_at, submissions_open, wrong_penalty_points, daily_run_cap, daily_submit_cap'

/** Rule Book: the organizers' own rules text plus sections generated from the LIVE settings, so the numbers shown here can never drift from what the platform enforces. */
export default function RuleBook() {
  const [cfg, setCfg] = useState<Cfg | null>(null); const [err, setErr] = useState<string | null>(null)
  useEffect(() => { supabase.from('event_config').select(COLS).eq('id', 1).single().then(({ data, error }) => { if (error || !data) setErr('Could not load the rules.'); else setCfg(data as Cfg) }) }, [])
  if (err) return <ErrorNote msg={err} />
  if (!cfg) return <Loading />
  return <>
    <h1 className="font-display text-2xl font-bold">Rule Book</h1>
    <p className="text-sm text-slate-400">{cfg.name}{cfg.starts_at ? ` · starts ${fmt(cfg.starts_at)}` : ''}{cfg.ends_at ? ` · ends ${fmt(cfg.ends_at)}` : ''}</p>
    {!cfg.submissions_open && <p className="mt-3 rounded bg-amber-500/10 p-3 text-sm text-amber-300">Submissions are paused by the organizers right now.</p>}

    <section className="card mt-4"><h2 className="font-display font-bold">Event rules</h2>
      {cfg.rules.trim() ? <p className="mt-2 whitespace-pre-wrap text-sm text-slate-300">{cfg.rules}</p> : <Empty>The organizers have not published extra rules yet.</Empty>}</section>

    <section className="card mt-4"><h2 className="font-display font-bold">How scoring works</h2>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-slate-300">
        <li>Every question has points. You earn them on your <b>first accepted</b> submission.</li>
        <li>Each wrong attempt before that costs <b>{cfg.wrong_penalty_points} points</b>. A question never goes below <b>0</b>.</li>
        <li>Wrong Answer, Runtime Error and Time Limit Exceeded count as wrong attempts. Compilation errors and judge errors do not.</li>
        <li>Example (100-point question): solved after 3 wrong attempts = {Math.max(0, 100 - 3 * cfg.wrong_penalty_points)} points; solved first try = 100.</li>
        <li>Unsolved questions never lose points, so trying a hard question cannot hurt you.</li></ul></section>

    <section className="card mt-4"><h2 className="font-display font-bold">How the leaderboard is ranked</h2>
      <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-slate-300">
        <li>More total points.</li>
        <li>Less total time from each question's release until you solved it.</li>
        <li>Less total time from when you first opened each question until you solved it.</li>
        <li>Fewer wrong attempts.</li>
        <li>Earlier last accepted answer.</li></ol>
      <p className="mt-2 text-xs text-slate-400">Only participants equal on all five share a rank. All times come from the server clock; your computer's clock is never used. Open a question to start your own timer.</p></section>

    <section className="card mt-4"><h2 className="font-display font-bold">Limits and the editor</h2>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-slate-300">
        <li>Languages: {LANGS.map(l => LANG_LABEL[l]).join(', ')}. Each question lists the languages it allows. <b>Java:</b> the public class must be named <code>Main</code>. Read input from standard input and print to standard output.</li>
        <li>Each day you can <b>Run</b> up to {cfg.daily_run_cap} times and <b>Submit</b> up to {cfg.daily_submit_cap} times. The counters reset at midnight IST. Judge errors do not count against you.</li>
        <li>Wait 3 seconds between runs and 10 seconds between submissions.</li>
        <li>Source code is limited to 32 KB. Each question has at most 15 test cases, and some are hidden.</li>
        <li>Grading stops at the first failing test, so the verdict shows the first problem found.</li>
        <li>Pasting into and dragging text onto the code editor is disabled. Type your own solution.</li>
        <li>Accounts are personal. Never share your sign-in codes.</li></ul></section>
  </>
}
