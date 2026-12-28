' LibreTV smart launcher (no visible window):
'   - If service is not running: start it in background silently,
'     then open the page automatically once the port is ready.
'   - If service is already running: open the page directly.
Option Explicit
Dim shell, fso, bat, url, tmp, i

Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

bat = fso.BuildPath(fso.GetParentFolderName(WScript.ScriptFullName), "start-libretv.bat")
url = "http://localhost:8080"
tmp = shell.ExpandEnvironmentStrings("%TEMP%") & "\libretv-port.txt"

Function IsListening()
  Dim ok
  ok = False
  shell.Run "cmd /c netstat -ano | findstr "":8080"" | findstr ""LISTENING"" > """ & tmp & """ 2>nul", 0, True
  If fso.FileExists(tmp) Then
    ' Note: ReadAll() on an empty (0-byte) file throws 800A003E,
    ' so use the file size instead of reading its content.
    If fso.GetFile(tmp).Size > 0 Then ok = True
    On Error Resume Next
    fso.DeleteFile tmp, True
    On Error GoTo 0
  End If
  IsListening = ok
End Function

If Not IsListening() Then
  ' Run service hidden in background (0 = hidden window, False = do not wait)
  shell.Run "cmd /c """ & bat & """", 0, False
  ' Poll the port every 0.5s, continue as soon as it is ready (max 20s)
  For i = 1 To 40
    WScript.Sleep 500
    If IsListening() Then Exit For
  Next
End If

' Open the default browser via the system protocol handler
shell.Run "rundll32 url.dll,FileProtocolHandler " & url, 0, False

