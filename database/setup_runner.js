import http from 'http';
import { spawn, execSync } from 'child_process';
import { existsSync, readFileSync, readdirSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PORT = process.env.SETUP_PORT || 3098;
const DB_DIR = __dirname;
const PROJECT_DIR = join(__dirname, '..');

// DB Container & Credential Defaults
const DB_CONTAINER = process.env.DB_CONTAINER || 'selma_db';
const DB_USER = process.env.DB_USER || 'postgres';
const DB_NAME = process.env.DB_NAME || 'mydatabase';
const DB_URI = process.env.PGRST_DB_URI; // from docker-compose env

console.log('Setup Runner environment:');
console.log(`DB_CONTAINER=${DB_CONTAINER}`);
console.log(`DB_USER=${DB_USER}`);
console.log(`DB_NAME=${DB_NAME}`);
console.log(`DB_URI=${DB_URI}`);
let isExecuting = false;
let executionLogs = [];

/**
 * Execute psql command via docker exec (or fallback to local psql)
 */
function runPsqlCommand(sqlOrFilePath, isFile = false) {
  return new Promise((resolve) => {
    const startTime = Date.now();

    let useDocker = false;
    try {
      const inspect = execSync(`docker inspect -f "{{.State.Running}}" ${DB_CONTAINER}`, { stdio: 'pipe' }).toString().trim();
      if (inspect === 'true') {
        useDocker = true;
      }
    } catch (e) {
      useDocker = false;
    }

    // Determine how to run psql
    console.log('Running psql command...');
    console.log(`Use DB_URI: ${!!DB_URI}, useDocker: ${useDocker}, isFile: ${isFile}`);
    let proc;
    // If a full DB URI is available, use the local psql client directly.
    if (DB_URI) {
      // DB_URI already contains host, port, user, password, db name, and JWT secret.
      if (isFile) {
        // Execute script file directly via -f flag
        proc = spawn('psql', ['-d', DB_URI, '-f', sqlOrFilePath], { shell: true });
      } else {
        // Single command execution – note the -c argument is a single string.
        proc = spawn('psql', ['-d', DB_URI, '-t', '-A', '-c', `"${sqlOrFilePath}"`], { shell: true });
      }
    } else if (useDocker) {
      // Fallback to Docker exec using explicit credentials.
      if (isFile) {
        proc = spawn('docker', ['exec', '-i', DB_CONTAINER, 'psql', '-U', DB_USER, '-d', DB_NAME], { shell: true });
      } else {
        proc = spawn('docker', ['exec', DB_CONTAINER, 'psql', '-U', DB_USER, '-d', DB_NAME, '-c', sqlOrFilePath], { shell: true });
      }
    } else {
      // Local psql fallback when only separate credentials are available.
      if (isFile) {
        proc = spawn('psql', ['-U', DB_USER, '-d', DB_NAME, '-f', sqlOrFilePath], { shell: true });
      } else {
        proc = spawn('psql', ['-U', DB_USER, '-d', DB_NAME, '-c', sqlOrFilePath], { shell: true });
      }
    }
    if (proc) {
      console.log('Spawned psql process:', proc.spawnargs.join(' '));
    }

    let stdout = '';
    let stderr = '';

    proc.stdout.on('data', (data) => { stdout += data.toString(); });
    proc.stderr.on('data', (data) => { stderr += data.toString(); });

    if (isFile) {
      // No need to pipe content; psql will read the file directly.
    }

    proc.on('close', (code) => {
      resolve({
        success: code === 0,
        code,
        stdout,
        stderr,
        durationMs: Date.now() - startTime
      });
    });

    proc.on('error', (err) => {
      resolve({
        success: false,
        code: 1,
        stdout: '',
        stderr: err.message,
        durationMs: Date.now() - startTime
      });
    });
  });
}

/**
 * Get ordered list of numbered SQL scripts in database/ (01_*.sql onwards)
 */
function getDatabaseScripts() {
  if (!existsSync(DB_DIR)) return [];
  const files = readdirSync(DB_DIR);
  return files
    .filter(f => f.endsWith('.sql') && /^\d{2}_/.test(f))
    .sort((a, b) => a.localeCompare(b))
    .map(f => ({
      fileName: f,
      filePath: join(DB_DIR, f)
    }));
}

/**
 * Scripts applied by POST /execute (after the mandatory 00 role bootstrap).
 * 00_postgrest_setup.sql is the legacy full copy of 02_postgrest_setup.sql and
 * cannot run before 01_schema.sql (it references public.users and other
 * tables), so let 02 handle the API schema/functions once the tables exist.
 */
function getExecutableScripts() {
  return getDatabaseScripts().filter(
    s => s.fileName !== '00_create_anon.sql' && s.fileName !== '00_postgrest_setup.sql'
  );
}

/**
 * Incremental migrations (15_*.sql and later) are applied on every deployment,
 * including already-populated databases. They must be idempotent.
 */
function getMigrationScripts() {
  return getDatabaseScripts().filter(
    s => parseInt(s.fileName.slice(0, 2), 10) >= 15
  );
}

/**
 * Check mandatory pgcrypto extension
 */
async function checkPgCrypto() {
  const res = await runPsqlCommand("SELECT extname FROM pg_extension WHERE extname = 'pgcrypto';");
  const installed = res.stdout.includes('pgcrypto');
  return {
    installed,
    rawOutput: res.stdout,
    error: res.stderr
  };
}

/**
 * Check if initial setup was already completed
 */
async function checkInitStatus() {
  const res = await runPsqlCommand("SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'system_init';");
  const hasInitTable = res.stdout.includes('1');
  if (!hasInitTable) {
    const tablesRes = await runPsqlCommand("SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public';");
    const match = tablesRes.stdout.match(/\b(\d+)\b/);
    const count = match ? parseInt(match[1], 10) : 0;
    return {
      initialized: count >= 5,
      initializedAt: null,
      tableCount: count
    };
  }

  const detailRes = await runPsqlCommand("SELECT initialized_at, status FROM system_init ORDER BY id DESC LIMIT 1;");
  return {
    initialized: true,
    initializedAt: detailRes.stdout.trim(),
    tableCount: 14
  };
}

/**
 * Execute root database scripts in sequential order
 */
async function executeScripts() {
  console.log('Starting script execution...');
  if (isExecuting) return { error: 'Initialization is already in progress' };
  isExecuting = true;
  executionLogs = [];

  // 1. Verify DB connection
  const connRes = await runPsqlCommand("SELECT 1;");
  if (!connRes.success) {
    isExecuting = false;
    return { error: 'Database connection failed', stderr: connRes.stderr };
  }

  // 2. Run 00_create_anon.sql specifically if it exists
  const anonScriptPath = join(DB_DIR, '00_create_anon.sql');
  if (existsSync(anonScriptPath)) {
    console.log('Running mandatory: 00_create_anon.sql');
    await runPsqlCommand(anonScriptPath, true);
  }

  const scripts = getExecutableScripts();
  let overallSuccess = true;
  const results = [];

  for (const script of scripts) {
    console.log(`Running script: ${script.fileName}`);
    const logItem = {
      fileName: script.fileName,
      status: 'running',
      stdout: '',
      stderr: '',
      durationMs: 0
    };
    executionLogs.push(logItem);

    const res = await runPsqlCommand(script.filePath, true);
    logItem.stdout = res.stdout;
    logItem.stderr = res.stderr;
    logItem.durationMs = res.durationMs;
    logItem.status = res.success ? 'success' : 'failed';

    results.push(logItem);

    if (!res.success) {
      overallSuccess = false;
      break;
    }
  }

  if (overallSuccess) {
    await runPsqlCommand(`
      CREATE TABLE IF NOT EXISTS system_init (
        id SERIAL PRIMARY KEY,
        initialized_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
        status VARCHAR(50) DEFAULT 'completed'
      );
      INSERT INTO system_init (status) VALUES ('completed');
    `);
  }

  isExecuting = false;
  return {
    success: overallSuccess,
    results
  };
}

/**
 * Apply incremental migrations (15_*.sql and later) on an existing database.
 * Safe to re-run: every migration must use IF NOT EXISTS / OR REPLACE guards.
 */
async function executeMigrations() {
  console.log('Starting incremental migrations...');
  if (isExecuting) return { error: 'Initialization is already in progress' };
  isExecuting = true;

  const results = [];
  let overallSuccess = true;

  for (const script of getMigrationScripts()) {
    console.log(`Running migration: ${script.fileName}`);
    const res = await runPsqlCommand(script.filePath, true);
    results.push({
      fileName: script.fileName,
      status: res.success ? 'success' : 'failed',
      stdout: res.stdout,
      stderr: res.stderr,
      durationMs: res.durationMs
    });

    if (!res.success) {
      overallSuccess = false;
      break;
    }
  }

  isExecuting = false;
  return { success: overallSuccess, results };
}

/**
 * Reset system / drop all public schema tables
 */
async function resetDatabase() {
  if (isExecuting) return { error: 'Execution in progress' };

  const sql = `
    DROP SCHEMA public CASCADE;
    CREATE SCHEMA public;
    GRANT ALL ON SCHEMA public TO public;
    GRANT ALL ON SCHEMA public TO ${DB_USER};
  `;

  const res = await runPsqlCommand(sql);
  return {
    success: res.success,
    stdout: res.stdout,
    stderr: res.stderr,
    durationMs: res.durationMs
  };
}

// HTTP API Server
const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const url = req.url.replace('/setup-api', '');

  // DB connection health check endpoint
  if (url === '/dbcheck' && req.method === 'GET') {
    const dbRes = await runPsqlCommand('SELECT 1;');
    const ok = dbRes.success;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok }));
    return;
  }

  // Status check endpoint
  if (url === '/status' || url === '/') {
    const scripts = getExecutableScripts();
    const pgCrypto = await checkPgCrypto();
    const initStatus = await checkInitStatus();

    const jsLibs = [
      'assets/js/test-config.js',
      'assets/js/mmpi-scoring.js',
      'assets/js/pg-config.js'
    ].map(rel => ({
      file: rel,
      exists: existsSync(join(PROJECT_DIR, 'frontend', rel))
    }));

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      isExecuting,
      scripts: scripts.map(s => s.fileName),
      pgCrypto,
      initStatus,
      jsLibs
    }));
    return;
  }

  // Execute scripts endpoint (all scripts)
  if (url === '/execute' && req.method === 'POST') {
    const result = await executeScripts();
    res.writeHead(result.error ? 400 : 200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
    return;
  }

  // Bootstrap pgcrypto + the PostgREST roles. Safe on a fresh database and on
  // a restored dump (restores do not include cluster roles).
  if (url === '/execute/00' && req.method === 'POST') {
    console.log('[API] Starting /execute/00 request...');
    const scriptPath = join(DB_DIR, '00_create_anon.sql');
    console.log(`[API] Running script: ${scriptPath}`);

    // Use isFile = true to execute the file directly, avoiding shell injection of $$ in SQL strings
    const dbRes = await runPsqlCommand(scriptPath, true);
    if (!dbRes.success) {
      console.error('[API] Error running 00_create_anon.sql:', dbRes);
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, result: dbRes }));
      return;
    }
    console.log('[API] Successfully executed 00_create_anon.sql');

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, result: dbRes }));
    return;
  }

  // Repair the PostgREST API objects on an already-populated database
  // (api schema, login/RPC functions, grants). Safe to re-run.
  if (url === '/execute/02' && req.method === 'POST') {
    console.log('[API] Starting /execute/02 request...');

    const anonScriptPath = join(DB_DIR, '00_create_anon.sql');
    const anonRes = await runPsqlCommand(anonScriptPath, true);
    if (!anonRes.success) {
      console.error('[API] Error running 00_create_anon.sql:', anonRes);
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, result: anonRes }));
      return;
    }

    const pgScriptPath = join(DB_DIR, '02_postgrest_setup.sql');
    console.log(`[API] Running script: ${pgScriptPath}`);
    const pgDbRes = await runPsqlCommand(pgScriptPath, true);

    if (pgDbRes.success) {
      console.log('[API] Successfully executed 02_postgrest_setup.sql');
    } else {
      console.error('[API] Error running 02_postgrest_setup.sql:', pgDbRes);
    }

    res.writeHead(pgDbRes.success ? 200 : 400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: pgDbRes.success, result: pgDbRes }));
    return;
  }


  // Apply incremental migrations (15_*.sql and later) on an existing database.
  if (url === '/execute/migrations' && req.method === 'POST') {
    const result = await executeMigrations();
    res.writeHead(result.error ? 400 : 200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
    return;
  }

  // Reset database / drop tables endpoint
  if (url === '/reset' && req.method === 'POST') {
    const result = await resetDatabase();
    res.writeHead(result.error ? 400 : 200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
    return;
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Endpoint not found' }));
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Database Setup Runner listening on http://0.0.0.0:${PORT}`);
});
