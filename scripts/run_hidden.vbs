' run_hidden.vbs — 无窗口运行 node 脚本（供计划任务调用，避免每 5 分钟闪黑窗口）
' 用法: wscript.exe //B //Nologo "run_hidden.vbs" "<node.exe 路径>" "<脚本路径>"
On Error Resume Next
Set sh = CreateObject("WScript.Shell")
node = WScript.Arguments(0)
script = WScript.Arguments(1)
cmd = """" & node & """ """ & script & """"
sh.Run cmd, 0, False
