[CmdletBinding(SupportsShouldProcess)]
param([Parameter(Mandatory)][ValidatePattern('^[a-z0-9]{20}$')][string]$ProjectRef)
$ErrorActionPreference = 'Stop'
Push-Location (Join-Path $PSScriptRoot '..')
try {
  node scripts/configure.mjs --check
  if ($LASTEXITCODE -ne 0) { throw 'Configure public settings first' }
  $settings = Get-Content src/config/runtimeConfig.js -Raw
  if (-not $settings.Contains("https://$ProjectRef.supabase.co")) { throw 'Project mismatch' }
  foreach ($name in 'device-action','delete-account','group-token','group-end','group-sweep','ice','push-notify','purge-media','summarize-ribbon','transcribe') {
    if ($PSCmdlet.ShouldProcess($ProjectRef, "Deploy function $name")) {
      supabase functions deploy $name --project-ref $ProjectRef --no-verify-jwt
      if ($LASTEXITCODE -ne 0) { throw "Failed to deploy $name" }
    }
  }
} finally { Pop-Location }

