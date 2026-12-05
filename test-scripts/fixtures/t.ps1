[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::WriteLine("PowerShell 中文输出测试")
Write-Output "第二行"
Write-Error "这是 stderr"
