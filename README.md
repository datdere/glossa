# Glossa

Claude가 쓴 Markdown 초안에 Word처럼 **여백 메모**를 달고, Claude Code가 그 메모를 한꺼번에 읽고 처리하게 하는 가벼운 데스크톱 편집기입니다.

이름은 중세 법학자들이 법전 여백에 단 주석 *glossa*에서 따왔습니다.

![Glossa 화면](docs/screenshot.png)

- 사람이 보는 화면(제목·목록·표가 서식대로 보이는 화면)에서 바로 고칩니다.
- 문장을 마우스로 드래그하면 바로 위에 **메모 추가** 버튼이 뜹니다. 누르면 오른쪽 여백에 메모가 붙고, 메모에는 답글을 이어 달 수 있습니다.
- 왼쪽 **목차**에서 제목을 누르면 그 위치로 이동합니다. 지금 읽는 절이 표시되고, 절마다 달린 메모 수도 보입니다.
- 여러 파일을 **탭**으로 열어 두고 오가며 작업할 수 있습니다. 탭마다 메모와 저장 상태가 따로 관리됩니다. 메모리를 아끼려고 최근에 본 탭 3개만 편집기를 띄워 두고, 나머지는 내용만 들고 있다가 다시 열 때 띄웁니다(이때 그 탭의 실행 취소 기록은 비워집니다).
- 메모는 MD 파일 안에 [CriticMarkup](https://github.com/CriticMarkup/CriticMarkup-toolkit) 형식으로 저장됩니다. 그래서 Claude Code가 파일만 읽어도 메모가 어느 문장에 달렸는지 압니다.
- Claude가 파일을 고치면 Glossa가 자동으로 다시 불러옵니다.

## 설치

[Releases](../../releases)에서 운영체제에 맞는 파일을 받습니다.

| 운영체제 | 파일 | 비고 |
|---|---|---|
| Windows 10/11 | `Glossa_x.y.z_x64-setup.exe` | 설치형. 관리자 권한이 필요 없습니다 |
| Windows 10/11 | `Glossa_x.y.z_portable.exe` | 설치 없이 바로 실행합니다 |
| macOS 10.15 이상 | `Glossa_x.y.z_universal.dmg` | Apple Silicon과 Intel 모두 지원합니다 |

코드 서명을 하지 않은 앱이라 처음 실행할 때 경고가 뜹니다.

백신에 따라서는 서명 없는 실행 파일을 붙잡아, 프로세스는 떠 있는데 창이 뜨지 않을 수 있습니다. 이때는 실행 파일을 다운로드 폴더 밖(예: `C:\Tools\Glossa`)으로 옮기거나, 백신의 검사 예외에 추가하세요. 원인을 확인하려면 `scripts/glossa-diag.ps1`을 실행해 보면 됩니다.

- **Windows**: "Windows의 PC 보호" 창에서 **추가 정보**를 누르고 **실행**을 누릅니다.
- **macOS**: 처음 열 때 차단되면 **시스템 설정 → 개인정보 보호 및 보안** 맨 아래에서 **그래도 열기**를 누릅니다.

## Claude Code 스킬 설치

`claude-skill/md-comments` 폴더를 사용자 스킬 폴더에 복사합니다.

- Windows: `C:\Users\<사용자>\.claude\skills\md-comments\`
- macOS: `~/.claude/skills/md-comments/`

특정 프로젝트에서만 쓰려면 `<프로젝트>/.claude/skills/md-comments/`에 둡니다.

## 사용 흐름

1. Claude Code가 `A.md` 초안을 만듭니다.
2. Glossa로 `A.md`를 엽니다. [열기]를 누르거나 창에 끌어다 놓습니다. Windows에서는 탐색기의 "연결 프로그램"으로도 열 수 있습니다.
   - 여러 파일을 한꺼번에 고르거나 끌어다 놓으면 파일마다 탭이 생깁니다.
   - 프로그램을 닫았다 다시 열면 열어 두었던 탭, 보던 탭, 탭마다 스크롤 위치가 그대로 돌아옵니다. 그 사이 지워지거나 옮겨진 파일, 5초 안에 응답이 없는 파일(끊긴 네트워크 드라이브, 꺼진 WSL 등)은 건너뜁니다.
   - 이 기록은 설정 폴더의 `session.json`에 있습니다 (Windows: `%APPDATA%\app.glossa.editor`, macOS: `~/Library/Application Support/app.glossa.editor`). 저장하지 않은 새 문서는 복원되지 않습니다.
3. 필요한 부분은 바로 고치고, 의견이 있는 문장은 드래그한 뒤 뜨는 [메모 추가]를 누릅니다. `Ctrl+Alt+M`도 됩니다.
   - 아무것도 선택하지 않고 메모를 추가하면 커서가 있는 문단 전체에 달립니다.
4. `Ctrl+S`로 저장합니다.
5. Claude Code에서 처리를 요청합니다.
   - `/md-comments A.md`를 입력하거나, "A.md 코멘트 처리해줘"라고 말합니다.
   - 스킬이 없다면 [Claude 지시문 복사] 결과를 붙여넣습니다.
6. Claude가 처리하면 Glossa 화면이 자동으로 바뀝니다. 뒤에 있는 탭도 함께 다시 불러옵니다.
   - 수정 요청은 본문에 반영되고 해당 메모가 사라집니다.
   - 질문과 논의에는 `@Claude` 답글이 달립니다.
   - 답글을 이어 달고 다시 5번으로 돌아갑니다.
7. 다 끝나면 [클린본 저장]으로 메모를 모두 뺀 사본을 만들 수 있습니다.

## 메모 저장 형식

```
{==대상 문장==}{>>@나: 이 부분 더 구체적으로<<}{>>@Claude: 이렇게 바꾸면 어떨까요?<<}
{>>@나: 대상 텍스트 없이 이 위치에 다는 메모<<}
```

- 메모가 달린 문장을 지우면 메모는 그 자리에 📍 위치 메모로 남습니다. 실행 취소하면 원래대로 돌아옵니다.
- [원문] 버튼으로 Markdown 원문을 보거나 직접 고칠 수 있습니다.
- 줄바꿈 방식(CRLF/LF)과 BOM은 원래 파일 그대로 유지합니다.

## 단축키

| 키 | 기능 |
|---|---|
| `Ctrl+Alt+M` / `Ctrl+Shift+M` | 메모 추가 (macOS는 `Cmd`) |
| `Ctrl+S` / `Ctrl+Shift+S` | 저장 / 다른 이름으로 저장 |
| `Ctrl+O` | 열기 (여러 파일 선택 가능) |
| `Ctrl+\` | 목차 보이기 / 숨기기 |
| `Ctrl+T` / `Ctrl+W` | 새 빈 탭 / 탭 닫기 (탭 가운데 클릭으로도 닫힘) |
| `Ctrl+Tab` / `Ctrl+Shift+Tab` | 다음 탭 / 이전 탭 |
| `Ctrl+1`~`Ctrl+9` | 해당 순서의 탭으로 이동 (`9`는 마지막 탭) |
| `Ctrl+B`, `Ctrl+I` | 굵게, 기울임 |
| `Ctrl+=` / `Ctrl+-`, `Ctrl+마우스 휠` | 글자 크게 / 작게 |
| 답글 칸에서 `Enter` | 답글 등록 (`Shift+Enter`는 줄바꿈) |

## 개발

필요한 것은 Node 22와 Rust(stable)이고, Linux라면 WebKitGTK 개발 패키지도 있어야 합니다.

```bash
npm install
```

```bash
npm run app
```

```bash
npm test
```

- `npm run app`은 데스크톱 앱을 개발 모드로 실행합니다.
- `npm test`는 Markdown 왕복 변환과 메모 동작을 브라우저에서 시험합니다.
- `npx vite build && node tests/perf.mjs`는 시작 시간, 불러온 용량, 큰 문서 8개를 탭으로 열었을 때의 메모리를 잽니다.

main 브랜치에 push하면 GitHub Actions가 Windows와 macOS 설치 파일을 빌드해 Releases에 올립니다. 릴리스 이름은 `package.json`의 버전(예: `v0.1.0`)을 따르고, 같은 버전으로 다시 push하면 그 릴리스의 파일을 새로 바꿉니다.

## 구성

- `src/`: 편집기 화면 (TipTap/ProseMirror)
  - `comments.js`: 메모 모델과 CriticMarkup 읽기·쓰기
  - `markdown.js`: Markdown 직렬화
- `src-tauri/`: 데스크톱 셸 (Tauri 2)
- `claude-skill/md-comments/`: Claude Code 스킬
- `tests/`: 브라우저 테스트 (`node tests/screens.mjs`로 화면 사진도 만듭니다)
- `scripts/gen-icons.mjs`: 쓰는 아이콘만 골라 `src/icons.js`로 묶습니다

## 사용한 디자인 자산

- 글꼴: [Pretendard](https://github.com/orioncactus/pretendard), [Instrument Serif](https://fonts.google.com/specimen/Instrument+Serif) (모두 SIL OFL 1.1)
- 아이콘: [Solar](https://www.figma.com/community/file/1166831539721848736) by 480 Design (CC BY 4.0)
- 디자인 원칙: [supanova-design-skill](https://github.com/uxjoseph/supanova-design-skill)을 문서 편집기에 맞게 골라 적용했습니다
