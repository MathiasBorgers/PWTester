import express, { Request, Response } from 'express'
import { exec } from 'child_process'
import fs from 'fs'
import path from 'path'

const app = express()
const PORT = 3333

// Allow request bodies up to 10mb.
// Why: generated Playwright spec files can be large, especially multi-case suites.
// The default Express limit of 100kb would reject them.
app.use(express.json({ limit: '10mb' }))

const TESTS_DIR = path.join(__dirname, '../tests')
const REPORTS_DIR = path.join(__dirname, '../reports')

for (const dir of [TESTS_DIR, REPORTS_DIR]) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true })
  }
}

app.use('/reports', express.static(REPORTS_DIR))

app.use('/history', async (req: Request, res: Response) => {
  const suffix = req.path === '/' ? '' : req.path
  const queryString = new URLSearchParams(req.query as Record<string, string>).toString()
  const target = `http://localhost:5069/runs${suffix}${queryString ? '?' + queryString : ''}`
  try {
    const response = await fetch(target, {
      method: req.method,
      headers: { 'Content-Type': 'application/json' },
      body: req.method !== 'GET' ? JSON.stringify(req.body) : undefined,
    })
    const data = await response.json()
    res.status(response.status).json(data)
  } catch {
    res.status(502).json({ error: 'History service unavailable — is PWHistory running?' })
  }
})

// ─────────────────────────────────────────────
// Test queue
// Why: Playwright tests must run sequentially — parallel runs share the same
// browser binaries and port space, causing flaky failures and corrupted reports.
// Each queued item is a function that returns a Promise; the processor picks
// one at a time and only starts the next when the current one resolves.
// ─────────────────────────────────────────────
type QueueItem = () => Promise<void>

const queue: QueueItem[] = []
let isRunning = false

function enqueue(task: QueueItem): void {
  queue.push(task)
  console.log(`📋 Queued — ${queue.length} test(s) waiting`)
  processQueue()
}

async function processQueue(): Promise<void> {
  // Only one runner at a time.
  if (isRunning || queue.length === 0) return
  isRunning = true
  const task = queue.shift()!
  try {
    await task()
  } finally {
    isRunning = false
    processQueue() // pick up the next item, if any
  }
}

// ─────────────────────────────────────────────
// GET /queue-status
// Returns how many tests are waiting and whether a test is currently running.
// Useful for polling from OutSystems to show a live queue indicator.
// ─────────────────────────────────────────────
app.get('/queue-status', (_req, res) => {
  res.json({
    running: isRunning,
    waiting: queue.length,
  })
})

// ─────────────────────────────────────────────
// POST /run-test
// Receives a Playwright spec file as a base64-encoded string, adds it to the
// queue, and responds once the test finishes. The caller blocks until its turn.
//
// Body: { fileName: string, testContent: string (base64) }
// ─────────────────────────────────────────────
app.post('/run-test', (req: Request, res: Response) => {
  const { fileName, testContent } = req.body

  if (!fileName || !testContent) {
    res.status(400).json({ error: 'fileName and testContent are required' })
    return
  }

  // Wrap the actual test execution in a Promise so the queue can await it.
  enqueue(() => new Promise<void>((resolve) => {
    const testPath = path.join(TESTS_DIR, fileName)

    try {
      const buffer = Buffer.from(testContent, 'base64')
      fs.writeFileSync(testPath, buffer)
      console.log(`\n▶  Running: ${fileName}`)
    } catch (writeError) {
      console.error('Could not write test file:', writeError)
      res.status(500).json({ error: 'Could not write test file' })
      resolve()
      return
    }

    const runId = Date.now().toString()
    const reportDir = path.join(REPORTS_DIR, runId)
    fs.mkdirSync(reportDir, { recursive: true })

    const testPathFormatted = testPath.replace(/\\/g, '/')
    const reportDirFormatted = reportDir.replace(/\\/g, '/')
    const cmd = `npx playwright test "${testPathFormatted}" --reporter=json,html --config=playwright.config.ts`

    const env = {
      ...process.env,
      PLAYWRIGHT_HTML_REPORT: reportDirFormatted,
    }

    exec(cmd, { timeout: 120000, cwd: path.join(__dirname, '..'), env }, (error, stdout, stderr) => {
      if (fs.existsSync(testPath)) {
        fs.unlinkSync(testPath)
      }

      const reportUrl = `http://localhost:${PORT}/reports/${runId}/index.html`

      try {
        console.log('RAW STDOUT:', stdout)
        console.log('RAW STDERR:', stderr)
        const rawJson = JSON.parse(stdout)
        const summary = parseResults(rawJson)

        console.log(`✅ Done: ${summary.passed} passed, ${summary.failed} failed (${summary.duration}ms)`)
        console.log(`📄 Report: ${reportUrl}`)

        res.json({ success: summary.failed === 0, summary, reportUrl })
      } catch {
        console.error('Could not parse Playwright output')
        console.error('stdout:', stdout)
        console.error('stderr:', stderr)

        res.json({ success: false, summary: null, reportUrl, rawOutput: stdout, rawError: stderr })
      }

      resolve() // signal the queue that this test is done
    })
  }))
})

// ─────────────────────────────────────────────
// GET /health
// ─────────────────────────────────────────────
app.get('/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() })
})

// ─────────────────────────────────────────────
// parseResults / collectTests
// ─────────────────────────────────────────────
function parseResults(raw: any) {
  const summary = {
    passed: 0,
    failed: 0,
    skipped: 0,
    suiteName: raw.suites?.[0]?.title?.replace('.spec.ts', '') ?? 'recorded-suite',
    duration: raw.stats?.duration ?? 0,
    results: [] as TestResult[],
  }

  for (const suite of raw.suites ?? []) {
    collectTests(suite, summary)
  }

  return summary
}

interface TestResult {
  title: string
  status: string
  duration: number
  error: string | null
}

function collectTests(suite: any, summary: ReturnType<typeof parseResults>) {
  for (const nested of suite.suites ?? []) {
    collectTests(nested, summary)
  }

  for (const spec of suite.specs ?? []) {
    for (const test of spec.tests ?? []) {
      const result = test.results?.[0]
      const status: string = result?.status ?? 'unknown'

      summary.results.push({
        title: spec.title,
        status,
        duration: result?.duration ?? 0,
        error: result?.error?.message ?? null,
      })

      if (status === 'passed') summary.passed++
      else if (status === 'failed') summary.failed++
      else if (status === 'skipped') summary.skipped++
    }
  }
}

// ─────────────────────────────────────────────
// Start the server
// ─────────────────────────────────────────────
const server = app.listen(PORT, () => {
  console.log(`🎭 Playwright Runner running on http://localhost:${PORT}`)
  console.log(`   POST /run-test          → execute a test (queued)`)
  console.log(`   GET  /queue-status      → running + waiting count`)
  console.log(`   GET  /health            → status check`)
  console.log(`   GET  /reports/:runId    → test report`)
  console.log(`   GET  /history           → all runs (via .NET)`)
  console.log(`   GET  /history/stats     → analytics (via .NET)`)
  console.log(`   POST /history           → save a run (via .NET)`)
})

process.on('SIGTERM', () => server.close())
process.on('SIGINT', () => server.close())