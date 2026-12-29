$login = Invoke-RestMethod -Method POST -Uri "https://learn-mcp-step-07.aiworkerss.workers.dev/auth/signin" -ContentType "application/json" -Body '{"email":"test@example.com","password":"password123"}'
$token = $login.token
$url = "https://learn-mcp-step-07.aiworkerss.workers.dev/mcp?token=$token"
Write-Host "=== FULL URL ==="
Write-Host $url
Write-Host "=== END URL ==="
Set-Clipboard -Value $url
Write-Host "(Copied to clipboard - paste in Claude connector URL field)"
