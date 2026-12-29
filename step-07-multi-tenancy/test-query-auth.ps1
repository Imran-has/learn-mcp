$login = Invoke-RestMethod -Method POST -Uri "https://learn-mcp-step-07.aiworkerss.workers.dev/auth/signin" -ContentType "application/json" -Body '{"email":"test@example.com","password":"password123"}'
$token = $login.token
Write-Host "Token length: $($token.Length)"

$headers = @{ Accept = "application/json, text/event-stream" }
$body = '{"jsonrpc":"2.0","method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"test","version":"1"}},"id":1}'

try {
    $r = Invoke-WebRequest -Uri "https://learn-mcp-step-07.aiworkerss.workers.dev/mcp?token=$token" -Headers $headers -Method POST -ContentType "application/json" -Body $body
    Write-Host "Status: $($r.StatusCode)"
    Write-Host "Response: $($r.Content)"
} catch {
    Write-Host "Status: $($_.Exception.Response.StatusCode.value__)"
    Write-Host "Error: $($_.ErrorDetails.Message)"
}
