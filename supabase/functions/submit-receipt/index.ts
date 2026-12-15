import { createClient } from 'npm:@supabase/supabase-js@2'
import { corsHeaders } from 'npm:@supabase/supabase-js@2/cors'

const maxFileSize = 8 * 1024 * 1024
const expectedAction = 'receipt_submit'

function jsonResponse(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  })
}

function readText(form: FormData, name: string, maxLength: number, required = true): string | null {
  const value = form.get(name)
  if (value === null && !required) return null
  if (typeof value !== 'string') throw new Error('Invalid submission')
  const trimmed = value.trim()
  if ((!trimmed && required) || trimmed.length > maxLength) throw new Error('Invalid submission')
  return trimmed || null
}

async function matchesImageSignature(file: File): Promise<boolean> {
  const bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer())
  if (file.type === 'image/jpeg') return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
  if (file.type === 'image/png') {
    return bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
      bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  }
  if (file.type === 'image/webp') {
    return bytes.length >= 12 && String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' &&
      String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP'
  }
  return false
}

async function verifyTurnstile(token: string, secret: string, request: Request) {
  const body = new FormData()
  body.set('secret', secret)
  body.set('response', token)
  const remoteIp = request.headers.get('cf-connecting-ip')
  if (remoteIp) body.set('remoteip', remoteIp)

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 10_000)
  try {
    const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body,
      signal: controller.signal,
    })
    if (!response.ok) return null
    return await response.json() as { success?: boolean; hostname?: string; action?: string }
  } finally {
    clearTimeout(timeout)
  }
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (request.method !== 'POST') return jsonResponse({ error: 'Method not allowed' }, 405)

  const contentType = request.headers.get('content-type') ?? ''
  if (!contentType.toLowerCase().startsWith('multipart/form-data')) {
    return jsonResponse({ error: 'Expected a multipart form' }, 415)
  }

  const contentLength = Number(request.headers.get('content-length'))
  if (Number.isFinite(contentLength) && contentLength > maxFileSize + 64_000) {
    return jsonResponse({ error: 'Submission is too large' }, 413)
  }

  const turnstileSecret = Deno.env.get('TURNSTILE_SECRET') ?? Deno.env.get('TURNSTILE_SECRET_KEY')
  const allowedHostnames = (Deno.env.get('TURNSTILE_HOSTNAMES') ?? Deno.env.get('TURNSTILE_ALLOWED_HOSTNAMES') ?? '')
    .split(',')
    .map((hostname) => hostname.trim().toLowerCase())
    .filter(Boolean)
  const supabaseUrl = Deno.env.get('SUPABASE_URL')
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!turnstileSecret || allowedHostnames.length === 0 || !supabaseUrl || !serviceRoleKey) {
    console.error('Submission function is missing required server configuration')
    return jsonResponse({ error: 'Submission service is not configured' }, 503)
  }

  let form: FormData
  try {
    form = await request.formData()
  } catch {
    return jsonResponse({ error: 'Invalid submission' }, 400)
  }

  const token = form.get('turnstileToken')
  if (typeof token !== 'string' || token.length === 0 || token.length > 2048) {
    return jsonResponse({ error: 'Complete the verification and retry' }, 400)
  }

  let verification: { success?: boolean; hostname?: string; action?: string } | null
  try {
    verification = await verifyTurnstile(token, turnstileSecret, request)
  } catch (error) {
    console.error('Turnstile verification request failed', error instanceof Error ? error.name : 'unknown')
    return jsonResponse({ error: 'Verification service is unavailable. Please retry.' }, 502)
  }

  if (!verification?.success || !verification.hostname || !allowedHostnames.includes(verification.hostname.toLowerCase())) {
    return jsonResponse({ error: 'Verification failed. Please retry.' }, 400)
  }
  if (verification.action !== expectedAction) {
    return jsonResponse({ error: 'Verification failed. Please retry.' }, 400)
  }

  let submission: Record<string, string | null>
  const file = form.get('receipt')
  try {
    if (!(file instanceof File) || file.size < 1 || file.size > maxFileSize || !await matchesImageSignature(file)) {
      return jsonResponse({ error: 'Upload a valid JPEG, PNG, or WebP image up to 8 MB' }, 400)
    }
    const email = readText(form, 'email', 254)
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Invalid submission')
    submission = {
      name: readText(form, 'name', 160),
      address: readText(form, 'address', 240),
      address_line2: readText(form, 'address_line2', 240, false),
      city: readText(form, 'city', 120),
      state: readText(form, 'state', 120),
      zip: readText(form, 'zip', 24),
      country: readText(form, 'country', 100),
      email,
    }
  } catch {
    return jsonResponse({ error: 'Check the form fields and receipt image, then retry.' }, 400)
  }

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  })
  const id = crypto.randomUUID()
  const receiptPath = `${id}/receipt`
  const { error: uploadError } = await adminClient.storage.from('receipts').upload(receiptPath, file, {
    contentType: file.type,
    cacheControl: '3600',
    upsert: false,
  })
  if (uploadError) {
    console.error('Receipt upload failed', uploadError.message)
    return jsonResponse({ error: 'We could not upload that receipt. Please retry.' }, 502)
  }

  const { error: insertError } = await adminClient.from('receipt_submissions').insert({
    ...submission,
    id,
    receipt_path: receiptPath,
  })
  if (insertError) {
    console.error('Receipt row insert failed', insertError.message)
    const { error: cleanupError } = await adminClient.storage.from('receipts').remove([receiptPath])
    if (cleanupError) console.error('Orphaned receipt cleanup failed', cleanupError.message)
    return jsonResponse({ error: 'We could not save the request. Please contact the program team.' }, 502)
  }

  return jsonResponse({ ok: true }, 201)
})