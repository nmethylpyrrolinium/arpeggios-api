// GET /api/lastfm
// Kept at this path so the portfolio front end needs no changes, but the data
// now comes from ListenBrainz (free, public, no API key). Last.fm made its
// read API Pro-only on 1 Dec 2026.
//
// Returns: currently playing (if any), recent listens, weekly top tracks and
// weekly top artist, in the same shape the old Last.fm handler used.
//
// Vercel env var:  LISTENBRAINZ_USERNAME   (falls back to LASTFM_USERNAME)

const LB = 'https://api.listenbrainz.org/1';
const UA = 'arpeggios-portfolio/1.0 (https://nmethylpyrrolinium.github.io/arpeggios)';

async function lb(path) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 8000);
  try {
    return await fetch(`${LB}${path}`, {
      headers: { 'User-Agent': UA, Accept: 'application/json' },
      signal: ctl.signal
    });
  } finally {
    clearTimeout(timer);
  }
}

// ListenBrainz stats return 204 (no body) until they have been computed.
async function jsonOrNull(r) {
  if (!r.ok || r.status === 204) return null;
  try { return await r.json(); } catch { return null; }
}

function cover(meta) {
  const mbid =
    meta?.mbid_mapping?.caa_release_mbid ||
    meta?.additional_info?.release_mbid ||
    null;
  return mbid ? `https://coverartarchive.org/release/${mbid}/front-500` : null;
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', 'https://nmethylpyrrolinium.github.io');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).end();

  const user = process.env.LISTENBRAINZ_USERNAME || process.env.LASTFM_USERNAME;
  if (!user) {
    return res.status(500).json({
      error: 'Missing LISTENBRAINZ_USERNAME environment variable',
      debug: { hasUsername: false }
    });
  }
  const u = encodeURIComponent(user);

  try {
    const [nowRes, listensRes, topTracksRes, topArtistsRes] = await Promise.all([
      lb(`/user/${u}/playing-now`),
      lb(`/user/${u}/listens?count=6`),
      lb(`/stats/user/${u}/recordings?range=this_week&count=5`),
      lb(`/stats/user/${u}/artists?range=this_week&count=1`)
    ]);

    if (!listensRes.ok) {
      const body = await listensRes.text();
      return res.status(listensRes.status === 404 ? 404 : 502).json({
        error: listensRes.status === 404
          ? `ListenBrainz user "${user}" not found`
          : `ListenBrainz API returned ${listensRes.status}`,
        debug: { username: user, body: body.slice(0, 300) }
      });
    }

    const nowData = await jsonOrNull(nowRes);
    const listensData = await jsonOrNull(listensRes);
    const topTracksData = await jsonOrNull(topTracksRes);
    const topArtistsData = await jsonOrNull(topArtistsRes);

    const nowListen = nowData?.payload?.listens?.[0] || null;
    const listens = listensData?.payload?.listens || [];

    res.setHeader('Cache-Control', 's-maxage=15, stale-while-revalidate=30');

    if (!nowListen && listens.length === 0) {
      return res.status(200).json({
        source: 'listenbrainz',
        playing: false,
        debug: { username: user, listenCount: 0 },
        timestamp: new Date().toISOString()
      });
    }

    const playing = Boolean(nowListen);
    const main = nowListen || listens[0];
    const m = main.track_metadata || {};
    const recentSource = playing ? listens : listens.slice(1);

    return res.status(200).json({
      source: 'listenbrainz',
      playing,
      track: {
        name: m.track_name || '',
        artist: m.artist_name || '',
        album: m.release_name || '',
        albumArt: cover(m),
        playedAt: !playing && main.listened_at
          ? new Date(Number(main.listened_at) * 1000).toISOString()
          : null
      },
      recent: recentSource.slice(0, 5).map(l => ({
        name: l.track_metadata?.track_name || '',
        artist: l.track_metadata?.artist_name || ''
      })),
      topTracks: (topTracksData?.payload?.recordings || []).map(r => ({
        name: r.track_name,
        artist: r.artist_name || '',
        playcount: String(r.listen_count ?? '')
      })),
      topArtist: topArtistsData?.payload?.artists?.[0]
        ? {
            name: topArtistsData.payload.artists[0].artist_name,
            playcount: String(topArtistsData.payload.artists[0].listen_count ?? '')
          }
        : null,
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    return res.status(500).json({ error: error.name === 'AbortError' ? 'ListenBrainz timed out' : error.message });
  }
}
