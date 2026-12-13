@echo off
rem Builds whisper.cpp's server and writes two engines:
rem   resources\whisper-gpu  with the Vulkan graphics backend (AMD, NVIDIA, Intel/AMD built-in graphics)
rem   resources\whisper      processor only (the same files without ggml-vulkan.dll)
rem Backends are loaded at run time (GGML_BACKEND_DL) and the processor code comes in variants for
rem every generation of x64 processor (GGML_CPU_ALL_VARIANTS), so it also runs on processors
rem without AVX2 (Pentium, Celeron, older Core and FX). The Microsoft C++ runtime is copied
rem alongside, so PCs without the Visual C++ Redistributable work too.
rem Needs: Visual Studio 2022 Build Tools (C++), CMake, Vulkan SDK, git.
rem Usage: scripts\build-whisper-vulkan.cmd [source folder]   (default %USERPROFILE%\sf-build\whisper.cpp)
setlocal
set TAG=v1.9.6
set SRC=%~1
if "%SRC%"=="" set SRC=%USERPROFILE%\sf-build\whisper.cpp
set OUT=%~dp0..\resources\whisper-gpu
set OUTCPU=%~dp0..\resources\whisper
set BUILD=%SRC%\build-vulkan-dl

if not exist "%SRC%\CMakeLists.txt" git clone --depth 1 --branch %TAG% https://github.com/ggml-org/whisper.cpp.git "%SRC%" || exit /b 1
for /f "usebackq tokens=*" %%i in (`"%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe" -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath`) do set VS=%%i
if "%VS%"=="" ( echo Visual Studio C++ Build Tools not found & exit /b 1 )
call "%VS%\VC\Auxiliary\Build\vcvars64.bat" >nul || exit /b 1
if "%VULKAN_SDK%"=="" for /d %%d in (C:\VulkanSDK\*) do set VULKAN_SDK=%%d
set PATH=%ProgramFiles%\CMake\bin;%VULKAN_SDK%\Bin;%PATH%

cmake -S "%SRC%" -B "%BUILD%" -G "Visual Studio 17 2022" -A x64 ^
  -DGGML_VULKAN=ON -DGGML_NATIVE=OFF -DGGML_BACKEND_DL=ON -DGGML_CPU_ALL_VARIANTS=ON ^
  -DBUILD_SHARED_LIBS=ON -DWHISPER_BUILD_EXAMPLES=ON -DWHISPER_BUILD_TESTS=OFF -DWHISPER_SDL2=OFF || exit /b 1
cmake --build "%BUILD%" --config Release -j || exit /b 1

rem the Microsoft C++ runtime (app-local copy, allowed by the Visual Studio redistribution terms)
set CRT=
for /d %%d in ("%VS%\VC\Redist\MSVC\14.*") do if exist "%%d\x64\Microsoft.VC143.CRT\msvcp140.dll" set CRT=%%d\x64\Microsoft.VC143.CRT

for %%o in ("%OUT%" "%OUTCPU%") do (
  if exist "%%~o" rmdir /s /q "%%~o"
  mkdir "%%~o"
  copy /y "%BUILD%\bin\Release\whisper-server.exe" "%%~o\" >nul
  copy /y "%BUILD%\bin\Release\whisper.dll" "%%~o\" >nul
  copy /y "%BUILD%\bin\Release\ggml.dll" "%%~o\" >nul
  copy /y "%BUILD%\bin\Release\ggml-base.dll" "%%~o\" >nul
  copy /y "%BUILD%\bin\Release\ggml-cpu-*.dll" "%%~o\" >nul
  copy /y "%SRC%\LICENSE" "%%~o\LICENSE-whisper.cpp.txt" >nul
  if defined CRT copy /y "%CRT%\msvcp140.dll" "%%~o\" >nul
  if defined CRT copy /y "%CRT%\vcruntime140.dll" "%%~o\" >nul
  if defined CRT copy /y "%CRT%\vcruntime140_1.dll" "%%~o\" >nul
)
copy /y "%BUILD%\bin\Release\ggml-vulkan.dll" "%OUT%\" >nul || exit /b 1
echo Engines written to %OUT% and %OUTCPU%
dir /b "%OUT%"
