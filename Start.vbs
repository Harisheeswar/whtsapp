Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName)
sh.Run "node.exe server.js", 0, False
WScript.Sleep 2200
sh.Run "http://127.0.0.1:38761/"
