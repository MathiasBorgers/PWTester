# Playwright Runner

Lokale REST API die Playwright tests uitvoert op aanvraag van OutSystems ODC.

## Setup

```bash
npm install
npx playwright install chromium
```

## Starten

```bash
npm run dev
```

Runner draait op `http://localhost:3333`

## Endpoints

### POST /run-test
Voert een Playwright test uit.

**Body:**
```json
{
  "fileName": "mijn-test.spec.ts",
  "testContent": "<base64 encoded test bestand>"
}
```

**Response (success):**
```json
{
  "success": true,
  "summary": {
    "passed": 2,
    "failed": 0,
    "skipped": 0,
    "duration": 3241,
    "tests": [
      {
        "title": "add item and delete item",
        "status": "passed",
        "duration": 1823,
        "error": null
      }
    ]
  }
}
```

**Response (failure):**
```json
{
  "success": false,
  "summary": {
    "passed": 1,
    "failed": 1,
    "skipped": 0,
    "duration": 4100,
    "tests": [
      {
        "title": "add item and delete item",
        "status": "failed",
        "duration": 2100,
        "error": "Expected 'foo' to equal 'bar'"
      }
    ]
  }
}
```

### GET /health
Check of de runner online is.

```json
{ "status": "ok", "timestamp": "2026-05-07T08:00:00.000Z" }
```

## Lokaal testen (PowerShell)

```powershell
# Encode een test bestand
$content = [Convert]::ToBase64String([IO.File]::ReadAllBytes("pad\naar\test.spec.ts"))

# Stuur naar runner
$body = @{ fileName = "test.spec.ts"; testContent = $content } | ConvertTo-Json
Invoke-RestMethod -Uri "http://localhost:3333/run-test" -Method POST -Body $body -ContentType "application/json"
```

## Publiek bereikbaar maken (voor OutSystems)

```bash
# Installeer ngrok via https://ngrok.com
ngrok http 3333
# Kopieer de https URL naar OutSystems REST consumption
```
