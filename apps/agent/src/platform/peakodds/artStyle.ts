// PunterGang's art direction: the one house style every post's picture is
// drawn in, who may appear in it, and what it may never show. The art director
// (agents/artDirector.ts) writes each concept, image prompt and image check
// from these, so the three never disagree.
//
// Only anonymous athletes appear. A real player beside betting content can
// read as that player endorsing it, and Australian and UK gambling-advertising
// rules forbid anything that appeals to children, so the look stays adult and
// poster-like.

/** How every PunterGang picture is drawn. */
export const PUNTERGANG_HOUSE_STYLE = `A bold halftone sports poster, like a screen-printed match-day poster: big flat
shapes, halftone dot shading, thick black ink outlines and a limited palette of
three or four flat inks on cream paper, the sport's kit colours among them.
Dramatic and adult, like a classic sports poster. A wide 16:9 composition with
its subject in the middle of the frame and nothing that matters near the edges,
so it still reads cropped to 5:3, to 21:8 and to 1200x630. No text anywhere in
the picture.`;

/** Who may appear in a PunterGang picture. */
export const PUNTERGANG_ART_FIGURES = `Only anonymous adult athletes in the sport's kit colours: faces turned away, in
shadow or simplified, so no real person can be recognised, and plain kits with no
badge, sponsor, name or number.`;

/** What no PunterGang picture may show: the concept, the drawing and the check are all held to it. */
export const PUNTERGANG_ART_BANS = [
  'a real, recognisable person, such as a real player, coach or umpire',
  "a real player's, coach's or team's name",
  'a team or league logo, a real club crest, or any other logo or brand mark',
  'text, lettering or numbers anywhere, on a shirt, a sign or a scoreboard included',
  'an odds board, a betting slip, money or a bookmaker',
  'anyone placing a bet or gambling',
  'anyone who looks under 18',
  'a cartoon, a mascot or a childlike look',
] as const;
