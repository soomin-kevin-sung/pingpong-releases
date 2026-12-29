import assert from 'node:assert/strict';

// Keep everything outside the two marked sections authored by hand.
function section(markdown, name, content) {
  const start = '<!-- pingpong:' + name + ' -->';
  const end = '<!-- /pingpong:' + name + ' -->';
  const before = markdown.indexOf(start);
  const after = markdown.indexOf(end);
  assert(before >= 0 && after > before && before === markdown.lastIndexOf(start)
    && after === markdown.lastIndexOf(end), 'Missing or duplicate README section: ' + name);
  return markdown.slice(0, before + start.length) + '\n' + content + '\n' + markdown.slice(after);
}

export function readme(markdown, info) {
  const notes = r => r.tag + (r.beta ? ' 베타' : ' 정식') + ' · [변경 사항](' + r.release + ')';
  const macDownload = r => '**[macOS (Apple Silicon) 다운로드](' + r.mac.installer.url + ')** · ';
  let line = '**[Windows x64 다운로드](' + info.installer.url + ')** · '
    + (info.mac ? macDownload(info) : '') + notes(info);
  if (info.macFallback) line += '\n\n' + macDownload(info.macFallback) + notes(info.macFallback);
  if (info.mac || info.macFallback)
    line += '\n\nMac 실험판은 macOS 14 이상이 필요합니다. Apple Developer ID 서명과 공증이 없어 실행이 차단될 수 있습니다.';
  const updated = section(markdown, 'download', line);
  if (info.schema === 5) return section(updated, 'upgrade',
    '0.1.20부터 베타 사용자는 새 베타와 정식판을, 정식판 사용자는 새 정식판만 자동으로 받습니다. ' +
    '앱 메뉴에서 ‘핑퐁 종료’를 선택하면 준비된 업데이트가 설치됩니다.\n\n수동으로 설치하려면 아래 순서를 따르세요.');
  return section(updated, 'upgrade', info.beta
    ? '이 베타는 자동으로 설치되지 않습니다.'
    : '앱의 설정에서 업데이트 상태를 확인하세요. 수동으로 새 버전을 설치하려면 아래 순서를 따르세요.');
}
