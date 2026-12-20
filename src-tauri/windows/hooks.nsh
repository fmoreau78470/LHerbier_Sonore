; Vérification des prérequis indispensables lors de l'installation Windows (NSIS).
; Note : WebView2 Runtime est déjà géré nativement par Tauri (downloadBootstrapper).
; Ce hook vérifie la présence de ffmpeg.exe et ffprobe.exe dans le PATH (Machine + User)
; et propose une installation automatique via winget (Gyan.FFmpeg) s'ils manquent.

!include "LogicLib.nsh"

!macro NSIS_HOOK_PREINSTALL
  nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$$env:Path = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User') + ';' + $$env:Path; if ((Get-Command ffmpeg.exe -ErrorAction SilentlyContinue) -and (Get-Command ffprobe.exe -ErrorAction SilentlyContinue)) { exit 0 } else { exit 1 }"`
  Pop $0

  ${If} $0 != 0
    nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$$env:Path = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User') + ';' + $$env:Path; if (Get-Command winget.exe -ErrorAction SilentlyContinue) { exit 0 } else { exit 1 }"`
    Pop $1

    ${If} $1 == 0
      MessageBox MB_ICONQUESTION|MB_YESNO|MB_DEFBUTTON1 "FFmpeg (avec ffprobe) est indispensable au fonctionnement de L'Herbier sonore (métadonnées, pré-écoute AIFF, mesure des niveaux et export audio), mais n'est pas détecté sur ce PC.$\r$\n$\r$\nSouhaitez-vous l'installer maintenant via winget (paquet Gyan.FFmpeg) ?" /SD IDNO IDYES _lhs_install_ffmpeg IDNO _lhs_warn_missing

      _lhs_install_ffmpeg:
        ExecWait `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -Command "$$env:Path = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User') + ';' + $$env:Path; winget.exe install --id Gyan.FFmpeg -e --accept-source-agreements --accept-package-agreements; exit $$LASTEXITCODE"` $2

        ; Revérifie dans les PATH Machine + User après installation.
        nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$$env:Path = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User') + ';' + $$env:Path; if ((Get-Command ffmpeg.exe -ErrorAction SilentlyContinue) -and (Get-Command ffprobe.exe -ErrorAction SilentlyContinue)) { exit 0 } else { exit 1 }"`
        Pop $0

        ${If} $0 == 0
          MessageBox MB_ICONINFORMATION|MB_OK "FFmpeg et ffprobe sont installés. L'installation de L'Herbier sonore va se poursuivre." /SD IDOK
          Goto _lhs_prereq_done
        ${Else}
          MessageBox MB_ICONEXCLAMATION|MB_OKCANCEL|MB_DEFBUTTON2 "L'installation automatique de FFmpeg a échoué ou a été annulée (code $2).$\r$\n$\r$\nInstallez-le manuellement avec : winget install Gyan.FFmpeg$\r$\n$\r$\nCliquez sur OK pour installer L'Herbier sonore malgré tout, ou sur Annuler pour interrompre." /SD IDOK IDCANCEL _lhs_abort_install
          Goto _lhs_prereq_done
        ${EndIf}

      _lhs_warn_missing:
        MessageBox MB_ICONEXCLAMATION|MB_OKCANCEL|MB_DEFBUTTON2 "L'Herbier sonore ne pourra pas lire les métadonnées ni exporter l'audio tant que FFmpeg ne sera pas installé (winget install Gyan.FFmpeg).$\r$\n$\r$\nCliquez sur OK pour continuer l'installation malgré tout, ou sur Annuler pour interrompre." /SD IDOK IDCANCEL _lhs_abort_install
        Goto _lhs_prereq_done

      _lhs_abort_install:
        Abort
    ${Else}
      MessageBox MB_ICONEXCLAMATION|MB_OKCANCEL|MB_DEFBUTTON2 "FFmpeg (avec ffprobe) est indispensable au fonctionnement de L'Herbier sonore mais n'est pas détecté sur ce PC, et winget n'est pas disponible.$\r$\n$\r$\nInstallez FFmpeg manuellement (https://ffmpeg.org/download.html) et ajoutez-le au PATH Windows.$\r$\n$\r$\nCliquez sur OK pour continuer l'installation malgré tout, ou sur Annuler pour interrompre." /SD IDOK IDCANCEL _lhs_abort_nowinget
      Goto _lhs_prereq_done

      _lhs_abort_nowinget:
        Abort
    ${EndIf}

    _lhs_prereq_done:
  ${EndIf}
!macroend