// Quiet: stops advertising and tracking scripts, and removes their images and frames.
const HOSTS = ('doubleclick.net googlesyndication.com googletagmanager.com googletagservices.com google-analytics.com googleadservices.com adservice.google.com ' +
  'facebook.net connect.facebook.net amazon-adsystem.com adnxs.com criteo.com criteo.net taboola.com outbrain.com scorecardresearch.com quantserve.com quantcount.com ' +
  'chartbeat.com chartbeat.net hotjar.com segment.com segment.io mixpanel.com optimizely.com newrelic.com nr-data.net pubmatic.com rubiconproject.com openx.net ' +
  'moatads.com adsrvr.org bluekai.com krxd.net demdex.net omtrdc.net branch.io onesignal.com pushwoosh.com sharethis.com addthis.com disqus.com disquscdn.com ' +
  'cookielaw.org onetrust.com cookiebot.com trustarc.com privacy-mgmt.com clarity.ms fullstory.com mouseflow.com intercom.io intercomcdn.com drift.com zdassets.com').split(' ');
const bad = u => { let h; try { h = new URL(u).hostname; } catch { return false; } return HOSTS.concat(plugin.store.get('hosts', [])).some(d => h === d || h.endsWith('.' + d)); };
const plugin = links.plugin({
  name: 'quiet', title: 'Quiet', version: '1.0', description: 'Blocks advertising and tracking scripts, images and frames.',
  script: url => !bad(url),
  page(doc, { url }) {
    for (const e of [...doc.querySelectorAll('img[src],iframe[src]')]) {
      let u; try { u = new URL(e.getAttribute('src'), url).href; } catch { continue; }
      if (bad(u) || (e.localName === 'img' && +e.getAttribute('width') === 1 && +e.getAttribute('height') === 1)) e.remove();
    }
  },
});
