@echo off
rem Build the ORDesk window host. Needs only the .NET Framework that ships with Windows.
setlocal
cd /d "%~dp0"
set CSC=%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe
if not exist "%CSC%" (
  echo Cannot find csc.exe. Install the .NET Framework 4.
  exit /b 1
)
"%CSC%" /nologo /target:winexe /platform:x64 /out:OrDeskHost.exe ^
  /r:Microsoft.Web.WebView2.Core.dll ^
  /r:Microsoft.Web.WebView2.WinForms.dll ^
  /r:System.Windows.Forms.dll ^
  /r:System.Drawing.dll ^
  OrDeskHost.cs
if errorlevel 1 exit /b 1
echo Built OrDeskHost.exe
