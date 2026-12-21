"""Translate one bounded interval of host samples to OTLP/HTTP JSON."""
import http.client
import json
import math
import secrets
import time


def attr(key, value):
    kind = 'intValue' if isinstance(value,int) else 'stringValue'
    return dict(key=key, value={kind:str(value)})


def payload(service, session, frames, stages, epoch, samples, drops):
    resource = dict(attributes=[attr('service.name', 'reohm.'+service),
                                attr('service.instance.id', session)])
    scope = dict(name='reohm.runtime',version='1')
    metrics, spans = [], []
    now = time.time_ns()

    def metric(name, unit, values):
        points = [dict(timeUnixNano=str(now),asDouble=float(v),attributes=tags)
                  for v,tags in values]
        if points:
            metrics.append(dict(name='reohm.'+name,unit=unit,gauge=dict(dataPoints=points)))

    for key in ['rss','footprint','cpu_cores']:
        values = [dict(timeUnixNano=str(t), asDouble=sample[key])
                  for t,sample in samples if key in sample]
        if values:
            metrics.append(dict(name='reohm.process.'+key,unit='1' if key=='cpu_cores' else 'By',
                                gauge=dict(dataPoints=values)))
    metric('dropped','1',[(n,[attr('source',k)]) for k,n in drops.items()])
    if frames:
        for f in frames:
            f['work'] = sum(f[s+'_ns'] for s in stages if s!='pace')
        metric('frames','1',[(len(frames),[])])
        metric('slow_frames','1',[(sum(f['work']>16_666_667 for f in frames),[])])
        metric('wasm.fuel.max','1',[(max(f['fuel'] for f in frames),[])])
        gpu={f["gpu_submit"]:f["gpu_ns"] for f in frames if f.get("gpu_submit")}
        if gpu:
            durations=sorted(gpu.values())
            metric('gpu.ms','ms',[(durations[math.ceil(len(durations)*q/100)-1]/1e6,[attr('percentile',q)]) for q in (50,95,99,100)])
            metric('gpu.allocated','By',[(frames[-1]['gpu_bytes'],[])])
        keys=['linear_bytes','pixel_bytes','asset_bytes','replay_bytes','peak_rss']
        if frames[-1]['alloc_enabled']:
            keys.extend(['heap','heap_peak'])
            for field,unit in [('allocs','1'),('bytes','By')]:
                metric('allocation.'+field,unit,
                       [(sum(r[s+'_'+field] for r in frames),[attr('stage',s)]) for s in stages])
        metric('memory','By',[(frames[-1][k],[attr('kind',k)]) for k in keys])
        for field in ['ns','cpu']:
            points=[]
            for s in stages+['frame']:
                times=sorted((r['work'] if field=='ns' else sum(r[k+'_cpu'] for k in stages if k!='pace'))
                             if s=='frame' else r[s+'_'+field] for r in frames)
                for pct in (50,95,99,100):
                    points.append((times[math.ceil(len(times)*pct/100)-1]/1e6,
                                   [attr('stage',s),attr('percentile',pct)]))
            metric('stage.'+('wall' if field=='ns' else 'thread_cpu'),'ms',points)
        # Preserve the worst complete work span each interval. Every frame remains in local CSV.
        f=max(frames,key=lambda r:r['work'])
        trace, root = secrets.token_hex(16), secrets.token_hex(8)
        start = epoch+f['start_ns']
        spans.append(dict(traceId=trace,spanId=root,name='frame',kind=1,
                          startTimeUnixNano=str(start),endTimeUnixNano=str(start+f['work']),
                          attributes=[attr(k,f[k]) for k in ('frame','state','fuel','reset')]))
        for s in stages:
            if s=='pace':
                continue
            end = start+f[s+'_ns']
            tags=[attr('thread.cpu_ns',f[s+'_cpu'])]
            if f['alloc_enabled']:
                tags.extend([attr('allocations',f[s+'_allocs']),attr('requested_bytes',f[s+'_bytes'])])
            spans.append(dict(traceId=trace,spanId=secrets.token_hex(8),parentSpanId=root,name=s,
                              kind=1,startTimeUnixNano=str(start),endTimeUnixNano=str(end),attributes=tags))
            start=end
    yield 'metrics',dict(resourceMetrics=[dict(resource=resource,scopeMetrics=[dict(scope=scope,metrics=metrics)])])
    if spans:
        yield 'traces',dict(resourceSpans=[dict(resource=resource,scopeSpans=[dict(scope=scope,spans=spans)])])


def send(port, kind, body):
    conn=http.client.HTTPConnection('127.0.0.1',port,timeout=.4)
    try:
        conn.request('POST','/v1/'+kind,json.dumps(body,separators=(',',':')),
                     {'Content-Type':'application/json'})
        res=conn.getresponse()
        data=res.read()
        if res.status!=200 or json.loads(data or b'{}').get('partialSuccess'):
            raise ValueError(f'Collector rejected {kind} ({res.status})')
    finally:
        conn.close()
