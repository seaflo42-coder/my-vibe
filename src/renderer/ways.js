'use strict';
/* 앱에서 직접 비워야 줄어드는 곳. 말끔이 파일을 지우면 앱이 고장 나거나 대화가 사라질 수 있어, 그 앱에서 비우는 순서만 알려 준다.
   앱 본체와 화면이 함께 쓴다. at: 홈 폴더 기준 위치(/로 시작하면 맥 전체 기준) · steps: 순서. {c}로 시작하는 줄은 터미널 명령
   warn: 잃을 수 있는 것 · note: 알아 둘 것 · app: 열어 줄 앱(번들 이름) · open: 앱이 아닌 곳 */
((root) => {
  const TERMINAL = { app: 'com.apple.Terminal', go: '터미널 열기' };
  const WAYS = [
    { id: 'kakao', name: '카카오톡', icon: 'chat', color: 'var(--orange)', what: '대화방에 쌓인 사진, 동영상, 파일', at: ['Library/Containers/com.kakao.KakaoTalkMac'], app: 'com.kakao.KakaoTalkMac', go: '카카오톡 열기',
      steps: ['필요한 사진과 파일을 먼저 다른 곳에 저장하세요. 오래된 것은 다시 받을 수 없어요.', '카카오톡 설정에 저장 공간이나 데이터를 관리하는 메뉴가 있으면, 거기서 사진과 동영상을 지우세요.', '그런 메뉴가 없으면 더 쓰지 않는 대화방에서 나가세요.'],
      warn: '대화방에서 나가면 휴대폰에서도 그 대화가 사라져요.' },
    { id: 'telegram', name: '텔레그램', icon: 'chat', color: 'var(--teal)', what: '대화에서 내려받은 사진과 동영상', at: ['Library/Group Containers/6N38VWS5BX.ru.keepcoder.Telegram', 'Library/Application Support/Telegram Desktop'], app: 'ru.keepcoder.Telegram', go: '텔레그램 열기',
      steps: ['텔레그램 설정에서 데이터 및 저장 공간(Data and Storage)을 여세요.', '저장 공간 사용(Storage Usage)에서 캐시 지우기(Clear Cache)를 누르세요.'],
      note: '일반 대화의 사진과 동영상은 텔레그램 서버에 남아 있어, 대화를 열면 다시 볼 수 있어요.' },
    { id: 'messages', name: '메시지', icon: 'chat', color: 'var(--green)', what: '문자와 iMessage로 주고받은 사진과 동영상', at: ['Library/Messages'], open: 'storage', go: '저장 공간 설정 열기',
      steps: ['시스템 설정 → 일반 → 저장 공간을 여세요.', '목록에서 메시지 오른쪽의 ⓘ를 누르면 첨부 파일이 큰 것부터 나와요.', '필요 없는 것을 골라 삭제하세요.'],
      warn: '메시지를 iCloud로 함께 쓰고 있으면, 아이폰에서도 같이 지워져요.' },
    { id: 'photos', name: '사진 보관함', icon: 'image', color: 'var(--purple)', what: '사진 앱에 든 원본 사진과 동영상', library: true, app: 'com.apple.Photos', go: '사진 앱 열기',
      steps: ['사진 앱의 메뉴 막대에서 사진 → 설정 → iCloud를 여세요.', 'iCloud 사진을 켜고 "Mac 저장 공간 최적화"를 고르세요.', '원본은 iCloud에 두고 맥에는 작은 사진만 남아요. 공간이 부족할 때 조금씩 줄어들어요.'],
      warn: 'iCloud에 사진 전체가 들어갈 만큼 남은 공간이 있어야 해요.' },
    { id: 'icloud', name: 'iCloud Drive', icon: 'cloud', color: 'var(--accent)', what: '이 맥에 내려받아 둔 iCloud 파일', at: ['Library/Mobile Documents'], open: 'icloud', go: 'iCloud Drive 열기',
      steps: ['Finder 왼쪽에서 iCloud Drive를 여세요.', '당분간 쓰지 않을 폴더를 오른쪽 클릭하고 "다운로드 항목 제거"를 누르세요.'],
      note: 'iCloud에는 그대로 남아 있어요. 다시 열면 그때 내려받아요.' },
    { id: 'docker', name: 'Docker', icon: 'box', color: 'var(--accent)', what: '내려받은 이미지와 만들어 둔 컨테이너', at: ['Library/Containers/com.docker.docker'], app: 'com.docker.docker', go: 'Docker 열기',
      steps: ['Docker Desktop의 Images에서 쓰지 않는 것을 골라 삭제(Delete)하세요.', '모두 지워도 되면 문제 해결(Troubleshoot) 화면에서 Clean / Purge data를 누르세요.'],
      warn: 'Clean / Purge data를 누르면 컨테이너 안에 저장한 데이터베이스까지 모두 사라져요.' },
    { id: 'simulator', name: '아이폰 시뮬레이터', icon: 'phone', color: 'var(--indigo)', what: 'Xcode가 만들어 둔 가상 아이폰과 iOS', at: ['Library/Developer/CoreSimulator', '/Library/Developer/CoreSimulator'], app: 'com.apple.dt.Xcode', go: 'Xcode 열기',
      steps: ['Xcode 메뉴에서 Window → Devices and Simulators → Simulators를 여세요.', '쓰지 않는 기기를 Control 키를 누른 채 누르고 Delete를 고르세요.', 'Xcode → Settings → Components에서 쓰지 않는 iOS 버전을 고르고 − 버튼을 누르세요.'],
      warn: '지운 가상 아이폰에 설치해 둔 앱과 자료도 함께 사라져요.' },
    { id: 'claude', name: 'Claude 앱의 가상 컴퓨터', icon: 'bot', color: 'var(--purple)', what: 'Claude 앱의 Cowork가 일할 때 쓰는 자리', at: ['Library/Application Support/Claude/vm_bundles'], app: 'com.anthropic.claudefordesktop', go: 'Claude 앱 열기',
      steps: ['Claude 앱 설정에 저장 공간(Storage)을 관리하는 메뉴가 있으면, 거기서 오래 쓰지 않은 작업을 지우세요.', '그런 메뉴가 없으면 화면 맨 위의 Help → Troubleshooting에서 "Delete Cowork VM Bundle"을 누르세요. 다음에 Cowork를 쓸 때 다시 내려받아요.'],
      warn: '이름이 비슷한 "Delete Cowork VM Sessions and Restart"를 누르면 Cowork에서 나눈 대화가 모두 사라져요.' },
    { id: 'ollama', name: 'Ollama AI 모델', icon: 'cpu', color: 'var(--gray)', what: '내려받은 AI 모델', at: ['.ollama'], ...TERMINAL,
      steps: ['터미널에서 아래 명령을 실행하면 내려받은 모델이 나와요.', '{c}ollama ls', '쓰지 않는 모델의 이름을 아래 명령 뒤에 붙여 지우세요.', '{c}ollama rm '], note: '다시 쓰려면 모델을 새로 내려받아야 해요.' },
    { id: 'lmstudio', name: 'LM Studio AI 모델', icon: 'cpu', color: 'var(--indigo)', what: '내려받은 AI 모델', at: ['.lmstudio', '.cache/lm-studio'], app: 'ai.elementlabs.lmstudio', go: 'LM Studio 열기',
      steps: ['LM Studio의 왼쪽에서 My Models를 여세요.', '쓰지 않는 모델을 골라 삭제(Delete)하세요.'], note: '다시 쓰려면 모델을 새로 내려받아야 해요.' },
    { id: 'huggingface', name: 'Hugging Face AI 모델', icon: 'cpu', color: 'var(--orange)', what: '내려받은 AI 모델과 자료', at: ['.cache/huggingface'], ...TERMINAL,
      steps: ['터미널에서 아래 명령을 실행하면 내려받은 모델이 나와요.', '{c}hf cache ls', '쓰지 않는 모델의 이름을 아래 명령 뒤에 붙여 지우세요.', '{c}hf cache rm '], note: '다시 쓰려면 모델을 새로 내려받아야 해요.' },
  ];
  const full = (at, home) => (at[0] === '/' ? at : `${home}/${at}`);

  /** 지도에서 찾은 것들. 큰 것부터 [{way, size, trail}] */
  function list(kinds, home, { find, keyOf }, least = api.LEAST) {
    const out = [];
    for (const way of WAYS) {
      let size = 0; let trail = null; let most = 0;
      const put = (chain) => { const x = chain[chain.length - 1]; size += x.s; if (x.s > most) { most = x.s; trail = chain.map(keyOf); } };
      for (const at of way.at || []) { const f = find(kinds, full(at, home)); if (f && f.exact) put(f.chain); }
      if (way.library) for (const k of kinds.filter((x) => x.n === 'photos')) for (const x of k.k || []) if (/\.photoslibrary$/i.test(x.n)) put([k, x]);
      if (size >= least) out.push({ way, size, trail });
    }
    return out.sort((a, b) => b.size - a.size);
  }
  /** 이 위치가 어느 안내에 드는지 */
  const of = (p, home) => WAYS.find((w) => (w.at || []).some((at) => p === full(at, home) || p.startsWith(`${full(at, home)}/`)) || (w.library && /\.photoslibrary$/i.test(p))) || null;
  const api = { WAYS, LEAST: 100e6, list, of }; // 이보다 작으면 비워도 티가 나지 않는다
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.WAYS = api;
})(typeof window === 'undefined' ? globalThis : window);
