@echo off
rem Atelier Messagerie impots - desactive la mise a jour automatique de l'extension.
schtasks /Delete /F /TN "Atelier Messagerie impots - mise a jour" >nul 2>&1
schtasks /Delete /F /TN "Atelier Messagerie impots - mise a jour (ouverture de session)" >nul 2>&1
echo.
echo  Mise a jour automatique d'Atelier Messagerie impots desactivee.
echo.
pause
