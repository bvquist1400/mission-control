/**
 * The Nashville skyline at the right of the date strip (baseline-redesign-v2
 * design packet, `mock/art/nashville.svg`, extracted from the Today
 * reference): river, bridge, skyline and sun. Kept local (no request); the
 * strip's CSS fades it toward the date and dims it in dark.
 */
export function NashvilleArt({ className }: { className?: string }) {
  return (
    <svg className={className} width="565" height="110" viewBox="0 0 565 110" preserveAspectRatio="none" aria-hidden="true" focusable="false">
      <defs>
      <pattern id="btp-w" width="7" height="7" patternUnits="userSpaceOnUse"><path d="M1 1h3v4H1z" fill="#e8e9d3" opacity=".69"/></pattern>
      <pattern id="btp-l" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(37)"><path d="M1 0v5" stroke="#285661" strokeWidth="1.8" opacity=".4"/></pattern>
      <pattern id="btp-z" width="4.5" height="7" patternUnits="userSpaceOnUse"><path d="M1 1v4" stroke="#acd0c8" strokeWidth="1.3"/></pattern>
      </defs>
      <circle cx="205" cy="56" r="32" fill="#e8a065"/>
      <path d="M67 43q14-4 19-3 5-8 12-6 8-9 17-4 10-1 15 7 18 0 25 6ZM246 26q13-3 19-4 8-10 17-6 7 0 13 6 11 0 19 4Z" fill="#d1ded6"/>
      <path d="M133 22q5 0 8 4 2-4 8-5m6-5q4 0 6 3 2-3 6-4m60 16q4 0 6 3 2-3 6-4" fill="none" stroke="#355a60" strokeWidth="1.3"/>
      <path d="M0 87Q51 56 86 61T158 65T218 59T309 47T393 52T565 45V110H0" fill="#abc5c2"/>
      <path d="M22 83Q76 67 114 74T183 70T271 65L399 54 565 50V98H22" fill="#7fa4a4"/>
      <g fill="#648f97"><path d="M147 87V68h17v-7h12v23h15V53h18v17h17V43h14v-4h10v28h7V51h12V34h17v32h35V45h15V31h23v32h28V26h18v17h11V32h10v30h24V47h26V32h21v22h20v40Z"/><path fill="url(#btp-w)" d="M152 84V69h20v14h21V55h14v17h21V46h18v28h28V38h10v33h49V35h23v25h35V32h11v20h45v30Z"/></g>
      <path d="M248 87V58h14v17h15V40h12V25h18v41h14V50h19V31h14v4h7v43h48V56h12V42h9v-8h14v32h9V22h19v45h10V52h26v27h19v9Z" fill="#316572"/>
      <path d="M280 77V44h12V28h12v42h19V53h13v29ZM342 77V38h15v39ZM425 77V47h15v30ZM456 78V26h13v52ZM486 77V54h17v23Z" fill="url(#btp-z)"/>
      <path d="M359 85V41h5V26l3-1 2-19 2 19 3 1v7h3v-6l7-6 7 6v6h3v-7l3-1 2-19 2 19 3 1v15h5v44Z" fill="#204858"/>
      <path d="M364 39h9v37h-9zm13-3h14v38h-14zm18 3h9v37h-9z" fill="url(#btp-w)"/>
      <path d="M217 84V65h25v-6h18v23h42V56h20v-7h8v35h78V64h18v18h19V65h21v20Z" fill="#dfb281"/>
      <path d="M217 84V65h25v-6h18v23h42V56h20v-7h8v35h78V64h18v18h19V65h21v20Z" fill="url(#btp-l)"/>
      <path d="M35 96Q172 79 291 83T565 72V110H35Z" fill="#70a09f"/>
      <path d="M76 91h108m16 0h70m-164 5h118m50 2h101m-34-10h64m-317 16h110m21-2h55m39 4h74" stroke="#d2dfc7" strokeWidth="1.4"/>
      <path d="M198 85H544M228 85v10m121-10v13m119-13v11" fill="none" stroke="#264d54" strokeWidth="4"/>
      <path d="M226 85q60-51 123 0 59-51 121 0" fill="none" stroke="#e9d8ae" strokeWidth="4"/>
      <path d="M226 84q60-51 123 0 59-51 121 0M249 84V70m14 14V64m16 20V60m16 24V60m16 24V64m15 20V70m47 14V69m14 15V64m15 20V60m16 24V60m16 24V64m15 20V70" fill="none" stroke="#224d56" strokeWidth="1.5"/>
      <path d="M0 106Q37 83 99 91T187 110ZM285 110Q440 100 565 58V110Z" fill="#527b62"/>
      <path d="M0 110Q32 79 92 92T187 110ZM285 110Q440 100 565 58V110Z" fill="url(#btp-l)"/>
      <g fill="#366055"><circle cx="481" cy="79" r="12"/><circle cx="504" cy="77" r="15"/><circle cx="521" cy="75" r="14"/><circle cx="535" cy="58" r="16"/><circle cx="563" cy="58" r="28"/><circle cx="138" cy="99" r="9"/><circle cx="99" cy="95" r="11"/><circle cx="112" cy="94" r="8"/></g>
      <path d="M0 109Q51 87 127 110ZM370 110Q493 95 565 63V110Z" fill="#1f4641"/>
      <path d="M435 110q65-16 130-22m-77 22q38-10 77-10" fill="none" stroke="#7c9b75" strokeWidth="2"/>
    </svg>
  );
}
