import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { InputError } from './config.js';

const execute = promisify(execFile);
let queued = Promise.resolve();

const officeCommand = `
$ErrorActionPreference = 'Stop'
$word = $env:COST_PREVIEW_FORMAT -eq 'docx'
$officeName = if ($word) { 'Word.Application' } else { 'PowerPoint.Application' }
$processName = if ($word) { 'WINWORD' } else { 'POWERPNT' }
$alreadyOpen = [bool](Get-Process -Name $processName -ErrorAction SilentlyContinue)
$app = $null
$document = $null
$security = $null
try {
    $app = New-Object -ComObject $officeName
    $security = $app.AutomationSecurity
    $app.AutomationSecurity = 3
    if ($word) {
        $document = $app.Documents.Open($env:COST_PREVIEW_INPUT, $false, $true, $false)
        $document.ExportAsFixedFormat($env:COST_PREVIEW_OUTPUT, 17)
    } else {
        $document = $app.Presentations.Open($env:COST_PREVIEW_INPUT, -1, 0, 0)
        $document.SaveAs($env:COST_PREVIEW_OUTPUT, 32, 0)
    }
} finally {
    if ($document) {
        try { if ($word) { $document.Close(0) } else { $document.Close() } } catch {}
        [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($document)
    }
    if ($app) {
        if ($null -ne $security) { try { $app.AutomationSecurity = $security } catch {} }
        try {
            if (!$alreadyOpen -and $word -and $app.Documents.Count -eq 0) { $app.Quit(0) }
            if (!$alreadyOpen -and !$word -and $app.Presentations.Count -eq 0) { $app.Quit() }
        } catch {}
        [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($app)
    }
}
`;

async function convert(bytes, format) {
  if (process.platform !== 'win32' || !['docx', 'pptx', 'ppt'].includes(format)) {
    throw new InputError('原版 Office 预览需要安装 Word 或 PowerPoint 的 Windows 服务端。', 503);
  }
  const work = await mkdtemp(join(tmpdir(), 'cost-reference-'));
  const input = join(work, `material.${format}`);
  const output = join(work, 'preview.pdf');
  try {
    await writeFile(input, bytes);
    await execute('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', officeCommand], {
      cwd: work, windowsHide: true, timeout: 100000, maxBuffer: 128 * 1024,
      env: { ...process.env, COST_PREVIEW_FORMAT: format, COST_PREVIEW_INPUT: input, COST_PREVIEW_OUTPUT: output },
    });
    return await readFile(output);
  } catch {
    throw new InputError('本机 Office 未能生成预览。可下载原件，或将文档另存为 PDF 后导入。', 422);
  } finally {
    await Promise.allSettled([unlink(input), unlink(output)]);
    await rmdir(work).catch(() => {});
  }
}

export function officePdf(bytes, format) {
  const job = queued.then(() => convert(bytes, format));
  queued = job.catch(() => {});
  return job;
}
