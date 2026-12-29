# Step 1: Signup
$body = '{"email":"test@example.com","password":"password123","name":"Test User"}'
Write-Host "--- Signing up ---"
try {
    $signup = Invoke-RestMethod -Method POST -Uri "https://learn-mcp-step-06.aiworkerss.workers.dev/auth/signup" -ContentType "application/json" -Body $body
    $signup | ConvertTo-Json
} catch {
    Write-Host "Signup: $($_.ErrorDetails.Message)"
}

# Step 2: Signin
Write-Host "--- Signing in ---"
$loginBody = '{"email":"test@example.com","password":"password123"}'
$login = Invoke-RestMethod -Method POST -Uri "https://learn-mcp-step-06.aiworkerss.workers.dev/auth/signin" -ContentType "application/json" -Body $loginBody
$login | ConvertTo-Json
Write-Host "TOKEN: $($login.token)"
