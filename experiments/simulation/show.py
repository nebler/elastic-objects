import json, sys
def R(v, n=0):
    return 'nan' if v != v else (round(v, n) if n else round(v))
for r in json.load(open(sys.argv[1])):
  for sc in sys.argv[2:] or ('hot','all'):
    m=r[sc]; print(f"{r['label']:<22}",sc,'ok',R(m['ok_frac'],4),'p50',R(m['p50'],1),'p99',R(m['p99'],1),{k:(R(v['p50']),R(v['p99'])) for k,v in m['region'].items()},'stale',R(m['stale_p50'],1),R(m['stale_p99'],1),'vis',R(m['vis_leader_p50'],1),'cpu',R(m['cpu_ms_per_req'],3),'xB',R(m['xbytes_per_req']), 'x50/99', R(m['p50_x'],1), R(m['p99_x'],1), 'mig', len(m['events']))
