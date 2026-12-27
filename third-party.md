# 핑퐁(PingPong) 배포판의 제3자 소프트웨어

## macOS · Apple Silicon

Finder에서 `PingPong.app`을 보조 클릭하고 **패키지 내용 보기**를 선택하세요. `Contents/Resources` 폴더의 `third-party.txt`에서 제3자 고지와 라이선스를, `eula-ko.md`에서 핑퐁 사용권 계약을 확인할 수 있습니다.

## Windows x64

설치 프로그램에 제3자 고지와 라이선스 전문을 담은 `third-party.txt`와 TAP 드라이버의 소스 압축 파일 `tap-source.zip`이 포함되어 있습니다. 설치 후 `C:\Program Files\pingpong\`에서 두 파일을 확인할 수 있습니다. 아래 링크를 통해 설치 전에도 드라이버 소스와 라이선스를 받을 수 있습니다.

### TAP-Windows6 9.27.0

가상 네트워크 어댑터에 [OpenVPN의 TAP-Windows6 공식 릴리스](https://github.com/OpenVPN/tap-windows6/releases/tag/9.27.0)를 사용합니다. `dist.win10.zip`에서 x64용 `OemVista.inf`, `tap0901.cat`, `tap0901.sys`를 수정 없이 함께 배포합니다. 드라이버 저작권은 OpenVPN Technologies, Inc.에 있으며 [GPL 버전 2](https://github.com/OpenVPN/tap-windows6/blob/9.27.0/COPYRIGHT.GPL)가 적용됩니다. WDK 관련 고지와 별도 헤더의 이용 조건은 [원본 라이선스 안내](https://github.com/OpenVPN/tap-windows6/blob/9.27.0/COPYING)에서 확인해 주세요.

- [TAP-Windows6 9.27.0 소스 ZIP](https://codeload.github.com/OpenVPN/tap-windows6/zip/refs/tags/9.27.0) · [소스 커밋](https://github.com/OpenVPN/tap-windows6/tree/0cad8664c2a51832df61f2e1853b6da317d1c129)
- 배포판에 포함된 `tap-source.zip`의 SHA-256은 `9348C6142E9A676E8DC0408062957FE4D80BAF224D080B8E2B9E519B7AD7F3E8`입니다.

### 주요 라이브러리

화면에는 [GPUI](https://crates.io/crates/gpui/0.3.0), 네트워크 통신에는 [iroh](https://crates.io/crates/iroh/1.7.0)를 사용합니다. 핑퐁은 릴레이 사용 중 직접 연결을 다시 시도하도록 iroh의 `src/socket/remote_map/remote_state.rs`를 수정했습니다. 두 라이브러리에 [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0)이 적용되며 iroh가 사용하는 Tailscale 유래 코드의 BSD 고지도 포함했습니다.

Rust 라이브러리와 런타임, 인증서 데이터 및 기타 구성 요소의 개별 조건은 함께 제공한 `third-party.txt`에 기재되어 있습니다. 각 고지는 해당 구성 요소에 적용됩니다.
