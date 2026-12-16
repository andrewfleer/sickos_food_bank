import '@fontsource/dm-sans/400.css'
import '@fontsource/dm-sans/500.css'
import '@fontsource/dm-sans/600.css'
import '@fontsource/dm-sans/700.css'
import '@fontsource/fraunces/500.css'
import '@fontsource/fraunces/500-italic.css'
import '@fontsource/fraunces/600.css'
import { createClient, type Session } from '@supabase/supabase-js'
import { ArrowRight, Check, CheckCircle2, Clock3, LockKeyhole, LogOut, Mail, Upload, XCircle } from 'lucide-react'
import { useEffect, useRef, useState, type ChangeEvent, type FormEvent, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'

import { TurnstileWidget } from './components/TurnstileWidget'
import { Button } from './components/ui/button'
import './index.css'

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL?.trim()
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY?.trim()
const turnstileSiteKey = import.meta.env.VITE_TURNSTILE_SITE_KEY?.trim()
const configuredThreshold = Number(import.meta.env.VITE_MINIMUM_THRESHOLD ?? '25')
const threshold = Number.isFinite(configuredThreshold) ? configuredThreshold : 25
const supabase = supabaseUrl && supabaseAnonKey ? createClient(supabaseUrl, supabaseAnonKey) : null
const maxFileSize = 8 * 1024 * 1024
const allowedTypes = ['image/jpeg', 'image/png', 'image/webp']

type Submission = {
  id: string
  name: string
  address: string
  address_line2: string | null
  city: string
  state: string
  zip: string
  country: string
  email: string
  receipt_path: string
  status: string
  created_at: string
  signedUrl: string | null
}

type Message = { text: string; error?: boolean } | null

const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })

function Field({ label, children, required = true }: { label: string; children: ReactNode; required?: boolean }) {
  return <label className="grid min-w-0 gap-1.5 text-xs font-semibold"><span>{label} {required ? <span className="text-red-600">*</span> : <span className="font-normal">(optional)</span>}</span>{children}</label>
}

function TextInput(props: React.InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={`h-11 w-full rounded-base border-2 border-border bg-white px-3 text-sm font-normal outline-none transition focus:ring-2 focus:ring-black focus:ring-offset-2 ${props.className ?? ''}`} />
}

function App() {
  const view = window.location.pathname.replace(/\/+$/, '') === '/admin' ? 'admin' : 'submit'
  const [file, setFile] = useState<File | null>(null)
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [fileError, setFileError] = useState('')
  const [submitMessage, setSubmitMessage] = useState<Message>(null)
  const [captchaToken, setCaptchaToken] = useState<string | null>(null)
  const [captchaError, setCaptchaError] = useState('')
  const [captchaWidgetVersion, setCaptchaWidgetVersion] = useState(0)
  const [formReady, setFormReady] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [loginMessage, setLoginMessage] = useState<Message>(null)
  const [signingIn, setSigningIn] = useState(false)
  const [session, setSession] = useState<Session | null>(null)
  const [submissions, setSubmissions] = useState<Submission[]>([])
  const [queueMessage, setQueueMessage] = useState<Message>(null)
  const [loadingQueue, setLoadingQueue] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!file) {
      setPreviewUrl(null)
      return
    }
    const url = URL.createObjectURL(file)
    setPreviewUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [file])

  useEffect(() => {
    if (!supabase) return
    let active = true
    void supabase.auth.getSession().then(({ data }) => {
      if (active && data.session?.user.app_metadata?.role === 'admin') setSession(data.session)
    })
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_OUT') setSession(null)
    })
    return () => {
      active = false
      subscription.unsubscribe()
    }
  }, [])

  async function refreshQueue() {
    if (!supabase) return
    setLoadingQueue(true)
    setQueueMessage(null)
    const { data, error } = await supabase
      .from('receipt_submissions')
      .select('id,name,address,address_line2,city,state,zip,country,email,receipt_path,status,created_at')
      .eq('status', 'pending')
      .order('created_at', { ascending: true })

    if (error) {
      console.error('Could not load receipt queue', error)
      setQueueMessage({ text: 'The review queue could not be loaded. Check the Supabase policies and try again.', error: true })
      setLoadingQueue(false)
      return
    }

    const rows = (data ?? []) as Omit<Submission, 'signedUrl'>[]
    const queued: Submission[] = await Promise.all(rows.map(async (submission) => {
      const { data: signedReceipt, error: signedUrlError } = await supabase.storage.from('receipts').createSignedUrl(submission.receipt_path, 300)
      return { ...submission, signedUrl: signedUrlError ? null : signedReceipt?.signedUrl ?? null }
    }))
    setSubmissions(queued)
    setLoadingQueue(false)
  }

  useEffect(() => {
    if (session?.user.app_metadata?.role === 'admin') void refreshQueue()
    else setSubmissions([])
  }, [session])

  function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const selected = event.currentTarget.files?.[0] ?? null
    setFileError('')
    setSubmitMessage(null)
    if (selected && !allowedTypes.includes(selected.type)) {
      event.currentTarget.value = ''
      setFile(null)
      setFileError('Choose a JPG, PNG or WebP image.')
      setFormReady(false)
      return
    }
    if (selected && selected.size > maxFileSize) {
      event.currentTarget.value = ''
      setFile(null)
      setFileError('This image is larger than 8 MB.')
      setFormReady(false)
      return
    }
    setFile(selected)
    setFormReady(event.currentTarget.form?.checkValidity() ?? false)
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!supabase) return
    const form = event.currentTarget
    if (!form.reportValidity()) return
    if (!file) {
      setFileError('Choose a receipt image before sending.')
      return
    }
    if (!captchaToken) {
      setCaptchaError('Complete the verification before sending.')
      return
    }

    setSubmitting(true)
    setSubmitMessage({ text: 'Sending your details securely…' })
    const formData = new FormData(form)
    formData.set('turnstileToken', captchaToken)
    const { error: submissionError } = await supabase.functions.invoke('submit-receipt', { body: formData })

    if (submissionError) {
      console.error('Receipt submission failed', submissionError)
      setSubmitMessage({ text: 'We could not submit your receipt. Please verify again and retry.', error: true })
      setSubmitting(false)
      setCaptchaToken(null)
      setCaptchaWidgetVersion((version) => version + 1)
      return
    }

    form.reset()
    setFile(null)
    setFormReady(false)
    setSubmitMessage({ text: 'Your receipt is in. Our team will review it and contact you if needed.' })
    setSubmitting(false)
    setCaptchaToken(null)
    setCaptchaWidgetVersion((version) => version + 1)
  }

  async function handleLogin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!supabase) return
    const form = event.currentTarget
    if (!form.reportValidity()) return
    setSigningIn(true)
    setLoginMessage({ text: 'Signing in…' })
    const formData = new FormData(form)
    const { data, error } = await supabase.auth.signInWithPassword({
      email: String(formData.get('email')).trim(),
      password: String(formData.get('password')),
    })
    setSigningIn(false)

    if (error || data.session?.user.app_metadata?.role !== 'admin') {
      if (data.session) await supabase.auth.signOut()
      setLoginMessage({ text: error ? 'Sign-in failed. Check your details and try again.' : 'This account does not have admin access.', error: true })
      return
    }
    form.reset()
    setLoginMessage(null)
    setSession(data.session)
  }

  async function handleSignOut() {
    if (!supabase) return
    await supabase.auth.signOut()
    setSession(null)
    setSubmissions([])
    setLoginMessage({ text: 'You have signed out.' })
  }

  async function handleVerify(id: string, amount: number): Promise<string | null> {
    if (!supabase) return 'Supabase is not configured.'
    if (!Number.isFinite(amount) || amount < threshold) return `Enter at least ${currency.format(threshold)} to verify.`
    const { error } = await supabase
      .from('receipt_submissions')
      .update({ status: 'verified', purchase_amount: amount, verified_at: new Date().toISOString() })
      .eq('id', id)
    if (error) {
      console.error('Could not verify receipt', error)
      return 'Could not save verification. Try again.'
    }
    await refreshQueue()
    return null
  }

  async function handleReject(id: string): Promise<string | null> {
    if (!supabase) return 'Supabase is not configured.'
    const { data, error } = await supabase
      .from('receipt_submissions')
      .update({ status: 'rejected' })
      .eq('id', id)
      .eq('status', 'pending')
      .select('id')
      .maybeSingle()
    if (error) {
      console.error('Could not reject receipt', error)
      return 'Could not reject this submission. Try again.'
    }
    if (!data) return 'This submission is no longer pending review.'
    await refreshQueue()
    return null
  }

  const isAdmin = session?.user.app_metadata?.role === 'admin'

  return (
    <div className="min-h-screen text-foreground">
      <header className="border-b-2 border-border bg-secondary-background">
        <div className="mx-auto flex h-[72px] max-w-6xl items-center justify-between px-5 sm:px-8">
          <a className="flex items-center gap-3 no-underline" href="/" aria-label="Sickos Committee home">
            <img className="size-11 shrink-0 rounded-full border-2 border-border bg-white object-cover object-center shadow-shadow" src="/sickos-logo-white.jpg" alt="Sickos Committee logo" width={44} height={44} />
            <span className="grid leading-tight"><strong className="text-sm font-bold">Sickos Committee</strong><small className="mt-1 text-[11px]">Food Bank Receipt Submission</small></span>
          </a>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-4 pb-8 sm:px-7">
        <section className="relative flex min-h-64 items-center justify-between gap-5 overflow-hidden py-9 text-white sm:py-11">
          <div className="relative z-10 max-w-2xl">
            <h1 className="font-serif text-4xl leading-[.98] font-semibold sm:text-5xl">Sickos Give Back 2026<br /><em className="not-italic text-main">supporting Food Gatherers </em></h1>
            <p className="mt-4 max-w-lg text-sm leading-6">Send us your receipt and the address where you would like your items mailed. We will review the submission.</p>
            <p className="mt-3 flex items-center gap-2 text-xs font-semibold"><LockKeyhole size={15} /> Your information is kept private and will be deleted after the fundraiser ends.</p>
          </div>
          <a
            className="relative z-10 hidden aspect-square w-36 shrink-0 rotate-3 items-center justify-center rounded-full border-2 border-border bg-white shadow-shadow no-underline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white sm:flex"
            href="https://give.foodgatherers.org/campaigns/48888-sickos-give-back"
            target="_blank"
            rel="noreferrer"
            aria-label="Donate to the Sickos Give Back food drive (opens in a new tab)"
          >
            <img className="h-28 w-28 object-contain" src="/food-gatherers-logo.png" alt="Food Gatherers" />
          </a>
        </section>

        {view === 'submit' ? (
          <section className="rounded-base border-2 border-border bg-secondary-background p-5 shadow-shadow sm:p-8" role="tabpanel" aria-label="Submit a receipt">
            <div className="flex items-start justify-between gap-4 border-b-2 border-border pb-5">
              <div><p className="mb-1 text-[10px] font-bold tracking-[.08em]">YOUR DETAILS</p><h2 className="font-serif text-2xl font-semibold sm:text-[28px]">Where should we send it?</h2></div>
              <span className="pt-2 text-[10px] font-semibold"><b className="text-red-600">*</b> Required</span>
            </div>
            <p className="pt-4 text-xs">
              If you have not yet donated, our food drive can be found{' '}
              <a
                className="font-semibold underline decoration-2 underline-offset-2"
                href="https://give.foodgatherers.org/campaigns/48888-sickos-give-back"
                target="_blank"
                rel="noreferrer"
              >
                here
              </a>
              .
            </p>

            <form
              className="pt-1"
              onSubmit={handleSubmit}
              onInput={(event) => setFormReady(event.currentTarget.checkValidity())}
            >
              <div className="border-b border-black/20 py-5">
                <SectionHeading number="01" title="Contact information" description="So we can reach you if we have a question." />
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Full name"><TextInput name="name" autoComplete="name" maxLength={160} placeholder="Name for delivery" required /></Field>
                  <Field label="Email address"><TextInput name="email" type="email" autoComplete="email" maxLength={254} placeholder="you@example.com" required /></Field>
                </div>
              </div>

              <div className="border-b border-black/20 py-5">
                <SectionHeading number="02" title="Mailing address" description="Use an address where you can receive mail." />
                <div className="grid gap-4">
                  <Field label="Address line 1"><TextInput name="address" autoComplete="address-line1" maxLength={240} placeholder="Street address or PO box" required /></Field>
                  <Field label="Apartment, suite, unit" required={false}><TextInput name="address_line2" autoComplete="address-line2" maxLength={240} placeholder="Apartment, suite, unit, etc." /></Field>
                  <div className="grid gap-4 sm:grid-cols-[1.05fr_1.2fr_.8fr]">
                    <Field label="City"><TextInput name="city" autoComplete="address-level2" maxLength={120} placeholder="City" required /></Field>
                    <Field label="State / province"><TextInput name="state" autoComplete="address-level1" maxLength={120} placeholder="State or province" required /></Field>
                    <Field label="ZIP / postal code"><TextInput name="zip" autoComplete="postal-code" maxLength={24} placeholder="ZIP or postal code" required /></Field>
                  </div>
                  <Field label="Country"><TextInput name="country" autoComplete="country-name" maxLength={100} placeholder="Country" required /></Field>
                </div>
              </div>

              <div className="py-5">
                <SectionHeading number="03" title="Your receipt" description="Upload a clear screenshot or photo of the receipt." />
                <label className="flex min-h-[78px] cursor-pointer items-center gap-3 rounded-base border-2 border-dashed border-border bg-maize-soft p-3 transition hover:-translate-y-0.5 hover:shadow-shadow sm:px-4">
                  <span className="grid size-10 shrink-0 place-items-center rounded-base border-2 border-border bg-main"><Upload size={18} /></span>
                  <span className="grid gap-1"><strong className="text-xs">{file?.name ?? 'Choose an image to upload'}</strong><small className="text-[10px]">JPG, PNG or WebP · up to 8 MB</small></span>
                  <span className="ml-auto inline-flex items-center gap-1 rounded-base border-2 border-border bg-white px-2.5 py-2 text-[10px] font-bold">Browse <ArrowRight size={13} /></span>
                  <input ref={fileInput} className="sr-only" type="file" name="receipt" accept="image/jpeg,image/png,image/webp" onChange={handleFileChange} required />
                </label>
                {fileError && <p className="mt-2 text-xs font-semibold text-red-700" role="alert">{fileError}</p>}
                {previewUrl && <div className="mt-3 flex items-center gap-3 rounded-base border-2 border-border bg-white p-2"><img className="size-14 rounded border border-black object-cover" src={previewUrl} alt="Selected receipt preview" /><span className="text-xs font-semibold">{file?.name}<small className="mt-1 block font-normal">{((file?.size ?? 0) / (1024 * 1024)).toFixed(2)} MB</small></span></div>}
              </div>

              <div className="border-t border-black/20 py-5">
                {turnstileSiteKey ? (
                  <TurnstileWidget
                    key={captchaWidgetVersion}
                    siteKey={turnstileSiteKey}
                    onToken={(token) => {
                      setCaptchaToken(token)
                      if (token) setCaptchaError('')
                    }}
                    onError={() => setCaptchaError('The verification could not load. Check your connection and retry.')}
                  />
                ) : <p className="text-xs font-semibold text-red-700" role="status">Set VITE_TURNSTILE_SITE_KEY in .env to enable CAPTCHA.</p>}
                {captchaError && <p className="mt-2 text-xs font-semibold text-red-700" role="alert">{captchaError}</p>}
                {turnstileSiteKey && <p className="mt-2 text-[10px]">Protected by Cloudflare Turnstile.</p>}
              </div>

              <div className="flex flex-col gap-4 border-t-2 border-border pt-5 sm:flex-row sm:items-center sm:justify-between">
                <p className="flex items-center gap-2 text-[10px] leading-5"><LockKeyhole size={15} className="shrink-0" /> Your information is kept private and will be deleted after the fundraiser ends.</p>
                <Button type="submit" disabled={!supabase || !turnstileSiteKey || !formReady || !captchaToken || submitting} className="w-full sm:w-auto">{submitting ? 'Sending…' : 'Send for review'} <ArrowRight size={16} /></Button>
              </div>
              {!supabase && <MessageLine message={{ text: 'Submissions are not connected yet. Add the Supabase values from .env.example to a local .env file.', error: true }} />}
              <MessageLine message={submitMessage} />
            </form>
          </section>
        ) : (
          <section className="rounded-base border-2 border-border bg-secondary-background p-5 shadow-shadow sm:p-8" role="tabpanel" aria-label="Admin review">
            <div className="flex flex-wrap items-center justify-between gap-4 border-b-2 border-border pb-5">
              <div><p className="mb-1 text-[10px] font-bold tracking-[.08em]">AUTHORIZED STAFF</p><h2 className="font-serif text-2xl font-semibold sm:text-[28px]">Receipt review</h2><p className="mt-2 text-xs">Minimum qualifying amount: <strong>{currency.format(threshold)}</strong></p></div>
              {isAdmin && <Button variant="neutral" size="sm" onClick={handleSignOut}><LogOut size={15} /> Sign out</Button>}
            </div>
            {isAdmin ? (
              <div className="pt-5">
                <div className="flex items-center justify-between border-b border-black/20 pb-3 text-xs"><span><strong>{submissions.length}</strong> awaiting review</span><span className="inline-flex items-center gap-1.5 font-semibold"><Clock3 size={14} /> Oldest first</span></div>
                {loadingQueue && <p className="py-8 text-center text-sm font-semibold">Loading submissions…</p>}
                {!loadingQueue && submissions.length === 0 && !queueMessage && <div className="flex min-h-44 flex-col items-center justify-center gap-2 text-center"><CheckCircle2 size={26} /><strong className="text-sm">All caught up.</strong><span className="text-xs">New submissions will appear here.</span></div>}
                <div className="divide-y divide-black/20">
                  {submissions.map((submission) => <ReviewRow key={submission.id} submission={submission} onVerify={handleVerify} onReject={handleReject} />)}
                </div>
                <MessageLine message={queueMessage} />
              </div>
            ) : (
              <form className="mx-auto mt-7 grid max-w-sm gap-4 rounded-base border-2 border-border bg-maize-soft p-5 shadow-shadow" onSubmit={handleLogin}>
                <div className="grid size-10 place-items-center rounded-base border-2 border-border bg-main"><LockKeyhole size={17} /></div>
                <div><h3 className="font-serif text-xl font-semibold">Staff sign in</h3><p className="mt-1 text-xs">Use an account that has been granted the admin role.</p></div>
                <Field label="Email address"><TextInput name="email" type="email" autoComplete="username" required /></Field>
                <Field label="Password"><TextInput name="password" type="password" autoComplete="current-password" required /></Field>
                <Button className="w-full" type="submit" disabled={!supabase || signingIn}>{signingIn ? 'Signing in…' : 'Sign in'} <ArrowRight size={15} /></Button>
                {!supabase && <MessageLine message={{ text: 'Connect Supabase to enable staff sign in.', error: true }} />}
                <MessageLine message={loginMessage} />
              </form>
            )}
          </section>
        )}

      </main>
    </div>
  )
}

function SectionHeading({ number, title, description }: { number: string; title: string; description: string }) {
  return <div className="mb-4 flex items-start gap-3"><span className="grid size-7 shrink-0 place-items-center rounded-full border-2 border-border bg-main text-[10px] font-bold">{number}</span><div><h3 className="text-sm font-bold">{title}</h3><p className="mt-1 text-[11px]">{description}</p></div></div>
}

function MessageLine({ message }: { message: Message }) {
  if (!message) return null
  return <p className={`mt-3 text-xs font-semibold ${message.error ? 'text-red-700' : 'text-green-800'}`} role="status" aria-live="polite">{message.text}</p>
}

function ReviewRow({ submission, onVerify, onReject }: {
  submission: Submission
  onVerify: (id: string, amount: number) => Promise<string | null>
  onReject: (id: string) => Promise<string | null>
}) {
  const [amount, setAmount] = useState('')
  const [message, setMessage] = useState<Message>(null)
  const [saving, setSaving] = useState(false)

  async function submitReview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const enteredAmount = Number(amount)
    if (!Number.isFinite(enteredAmount) || enteredAmount < threshold) {
      setMessage({ text: `The amount must be at least ${currency.format(threshold)}.`, error: true })
      return
    }
    setSaving(true)
    const error = await onVerify(submission.id, enteredAmount)
    setSaving(false)
    if (error) setMessage({ text: error, error: true })
  }

  async function rejectSubmission() {
    if (!window.confirm('Reject this submission? It will remain in the database but leave the pending review list.')) return
    setSaving(true)
    setMessage(null)
    const error = await onReject(submission.id)
    setSaving(false)
    if (error) setMessage({ text: error, error: true })
  }

  return (
    <article className="grid gap-4 py-5 md:grid-cols-[minmax(0,1fr)_160px_minmax(190px,.8fr)] md:items-start">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2"><h3 className="text-sm font-bold">{submission.name}</h3><span className="inline-flex items-center gap-1 rounded border-2 border-border bg-main px-1.5 py-0.5 text-[9px] font-bold"><Clock3 size={11} /> Pending</span></div>
        <p className="mt-2 whitespace-pre-line text-xs leading-5">{[submission.address, submission.address_line2, `${submission.city}, ${submission.state} ${submission.zip}`, submission.country].filter(Boolean).join('\n')}</p>
        <a className="mt-2 inline-flex items-center gap-1.5 break-all text-xs font-semibold underline decoration-2 underline-offset-2" href={`mailto:${encodeURIComponent(submission.email)}`}><Mail size={13} className="shrink-0" />{submission.email}</a>
        <p className="mt-2 text-[10px]">Submitted {new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(submission.created_at))}</p>
      </div>
      <div className="grid min-h-36 place-items-center overflow-hidden rounded-base border-2 border-border bg-maize-soft">
        {submission.signedUrl ? <a href={submission.signedUrl} target="_blank" rel="noreferrer" aria-label={`Open receipt image for ${submission.name}`}><img className="h-36 w-full object-cover" src={submission.signedUrl} alt={`Uploaded receipt for ${submission.name}`} /></a> : <p className="p-3 text-center text-xs">Receipt image is unavailable.</p>}
      </div>
      <form className="grid gap-2 sm:grid-cols-2 md:grid-cols-1" onSubmit={submitReview}>
        <label className="grid gap-1.5 text-[10px] font-bold">Eligible receipt total (USD)<input className="h-10 w-full rounded-base border-2 border-border bg-white px-3 text-sm font-normal outline-none focus:ring-2 focus:ring-black focus:ring-offset-2" type="number" min="0" step="0.01" placeholder="0.00" value={amount} onChange={(event) => setAmount(event.currentTarget.value)} required /></label>
        <Button type="submit" disabled={saving} className="w-full self-end"><Check size={15} /> {saving ? 'Saving…' : 'Mark verified'}</Button>
        <Button type="button" variant="neutral" disabled={saving} onClick={rejectSubmission} className="w-full sm:col-span-2 md:col-span-1"><XCircle size={15} /> Reject</Button>
        {message && <p className={`text-xs font-semibold sm:col-span-2 md:col-span-1 ${message.error ? 'text-red-700' : 'text-green-800'}`} role="alert">{message.text}</p>}
      </form>
    </article>
  )
}

const appElement = document.getElementById('app')!
const root = import.meta.hot?.data.root ?? createRoot(appElement)
if (import.meta.hot) import.meta.hot.data.root = root
root.render(<App />)