; Shared by interactive installs and Tauri's passive updater.
; Keep Tauri's page order, update detection, shortcuts and uninstall logic.
!define MUI_BGCOLOR "0B1C22"
!define MUI_TEXTCOLOR "F1FFF9"
!define MUI_PAGE_CUSTOMFUNCTION_SHOW HytWelcomeShow
!define MUI_HEADERIMAGE_RIGHT
!define MUI_HEADERIMAGE_BITMAP_STRETCH FitControl
!define MUI_WELCOMEFINISHPAGE_BITMAP_STRETCH FitControl
!define MUI_INSTFILESPAGE_COLORS "83F3CA 102D2B"
!define MUI_WELCOMEPAGE_TITLE "$(HytWelcome)"
!define MUI_WELCOMEPAGE_TEXT "$(HytIntro)"
!define MUI_FINISHPAGE_TITLE "$(HytDone)"
!define MUI_FINISHPAGE_TEXT "$(HytFinish)"

LangString HytWelcome 1049 "Установка Hytpotchi"
LangString HytWelcome 1033 "Install Hytpotchi"
LangString HytIntro 1049 "Ваши сборки, друзья и косметика в одном лаунчере Minecraft.$\r$\n$\r$\nЗакройте лаунчер и игру перед установкой.$\r$\n$\r$\nНа следующем шаге выберите папку для установки. Лаунчер будет доступен в вашей учётной записи Windows."
LangString HytIntro 1033 "Your Minecraft packs, friends and cosmetics in one launcher.$\r$\n$\r$\nClose Minecraft and Hytpotchi before installing.$\r$\n$\r$\nChoose an installation folder for your Windows account on the next screen."
LangString HytDone 1049 "Hytpotchi установлен"
LangString HytDone 1033 "Hytpotchi is ready"
LangString HytFinish 1049 "Откройте лаунчер и выберите сборку на главной странице. Чтобы играть с друзьями, откройте раздел «Друзья»."
LangString HytFinish 1033 "Open the launcher and choose a pack on the home screen. Visit Friends to play together."

LangString HytTag 1049 "МАСТЕР УСТАНОВКИ"
LangString HytTag 1033 "SETUP WIZARD"
LangString HytHeading 1049 "Добро пожаловать!"
LangString HytHeading 1033 "Welcome!"
LangString HytSub 1049 "Сборки, друзья и косметика в одном лаунчере Minecraft."
LangString HytSub 1033 "Minecraft packs, friends and cosmetics in one launcher."
LangString HytStepOne 1049 "Закройте игру и лаунчер"
LangString HytStepOne 1033 "Close Minecraft and Hytpotchi"
LangString HytStepTwo 1049 "Выберите папку установки"
LangString HytStepTwo 1033 "Choose the installation folder"
LangString HytStepThree 1049 "Запустите Hytpotchi"
LangString HytStepThree 1033 "Launch Hytpotchi"

Var HytFont
Var HytBold
Var HytLarge
Var HytSmall

!macro HytLabel X Y W H CONTENT FONT COLOR BACK
  ${NSD_CreateLabel} ${X}u ${Y}u ${W}u ${H}u "${CONTENT}"
  Pop $0
  SetCtlColors $0 "${COLOR}" "${BACK}"
  SendMessage $0 ${WM_SETFONT} ${FONT} 1
!macroend

Function HytWelcomeShow
  Push $0
  Push $1
  Push $2
  Push $3
  FindWindow $1 "#32770" "" $HWNDPARENT
  GetDlgItem $0 $1 1201
  ShowWindow $0 ${SW_HIDE}
  GetDlgItem $0 $1 1202
  ShowWindow $0 ${SW_HIDE}
  StrCmp $HytFont "" 0 fonts_ready
    CreateFont $HytFont "Segoe UI" 10 400
    CreateFont $HytBold "Segoe UI" 10 600
    CreateFont $HytLarge "Segoe UI" 17 700
    CreateFont $HytSmall "Segoe UI" 8 700
  fonts_ready:
  GetDLLVersion "$EXEPATH" $1 $2
  IntOp $3 $1 >> 16
  IntOp $1 $1 & 0xFFFF
  IntOp $2 $2 >> 16
  !insertmacro HytLabel 124 14 122 13 "$(HytTag)" $HytSmall 65E5BC 0B1C22
  !insertmacro HytLabel 255 14 60 13 "v$3.$1.$2    x64" $HytSmall A5C6C3 0B1C22
  !insertmacro HytLabel 123 31 200 24 "$(HytHeading)" $HytLarge F4FFF9 0B1C22
  !insertmacro HytLabel 124 59 184 29 "$(HytSub)" $HytFont ABC5C7 0B1C22
  !insertmacro HytLabel 124 96 186 1 " " $HytSmall 234249 234249
  !insertmacro HytLabel 124 108 21 13 "  01" $HytSmall 74F1C8 17433F
  !insertmacro HytLabel 152 106 164 17 "$(HytStepOne)" $HytBold E1F4F1 0B1C22
  !insertmacro HytLabel 124 132 21 13 "  02" $HytSmall 74F1C8 17433F
  !insertmacro HytLabel 152 130 164 17 "$(HytStepTwo)" $HytBold E1F4F1 0B1C22
  !insertmacro HytLabel 124 156 21 13 "  03" $HytSmall 74F1C8 17433F
  !insertmacro HytLabel 152 154 164 17 "$(HytStepThree)" $HytBold E1F4F1 0B1C22
  Pop $3
  Pop $2
  Pop $1
  Pop $0
FunctionEnd
