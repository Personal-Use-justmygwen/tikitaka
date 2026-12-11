# Tikitaka

SillyTavern용 실시간 대화 감각(Real-Time Awareness) 단독 확장입니다.

## 주요 기능

- **Message Gap**: 답장 간격이 설정한 최소 시간 이상 벌어지면 경과 시간 알림을 프롬프트에 자동 주입합니다. (유저 지각 답장 / 캐릭터 연속 발화 모두 지원)
- **Real-Time**: 매 턴 현재 시각 프롬프트를 주입하며, 캐릭터/그룹별 개별 시간대(서머타임 자동 반영)를 지정할 수 있습니다.
- **Prompt Timestamps**: 전송되는 프롬프트의 각 메시지 앞에 날짜/시간 스탬프를 부착하며(원본 채팅 보존), AI가 스탬프를 따라 출력할 경우 자동 제거할 수 있습니다.
- **캐릭터/그룹별 개별 활성화**: 채팅 중인 캐릭터·그룹마다 켜고 끌 수 있으며, 기본 활성화 여부 및 슬래시 명령어 메시지 제외 옵션을 제공합니다.

## 설치 방법

### 방법 1: 폴더 직접 복사
`tikitaka` 폴더 전체를 SillyTavern의 아래 경로에 복사한 뒤 SillyTavern을 새로고침하세요.

```
SillyTavern/public/scripts/extensions/third-party/tikitaka/
├── manifest.json
├── index.js
└── style.css
```

### 방법 2: Git URL로 설치
이 폴더를 GitHub 저장소에 올린 뒤, SillyTavern의 **Extensions → Install extension**에 저장소 URL을 입력해 설치할 수 있습니다.
