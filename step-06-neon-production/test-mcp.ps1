$token = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhYzlkZDQwOTliZWQ4YjgxNjYwOTkxY2MyZjlmN2JhMiIsIm9yZ0lkIjoiZTcxYzkzNDk0YzcyM2I1N2Q4MmQ5ZTNhYjhhZjA4NzMiLCJyb2xlIjoiYWRtaW4iLCJlbWFpbCI6InRlc3RAZXhhbXBsZS5jb20iLCJpYXQiOjE3OTc5NTkzNTQsImV4cCI6MTc5ODA0NTc1NH0.IeDzzo-et6KCsfys4fQiAo9VoOQWuUwtAiCCeMZCCLM"

$headers = @{
    Authorization = "Bearer $token"
    Accept = "application/json, text/event-stream"
}

$body = '{"jsonrpc":"2.0","method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"test","version":"1"}},"id":1}'

try {
    $response = Invoke-WebRequest -Uri "https://learn-mcp-step-06.aiworkerss.workers.dev/mcp" -Headers $headers -Method POST -ContentType "application/json" -Body $body
    Write-Host "Status: $($response.StatusCode)"
    Write-Host "Response: $($response.Content)"
} catch {
    Write-Host "Status: $($_.Exception.Response.StatusCode.value__)"
    Write-Host "Error: $($_.ErrorDetails.Message)"
}
