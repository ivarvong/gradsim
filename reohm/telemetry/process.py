"""Read only the launched process. Cumulative CPU is measured independently of frame pacing."""
import ctypes as c
import os
from pathlib import Path
import sys
import time

if sys.platform=='darwin':
    lib=c.CDLL('/usr/lib/libproc.dylib')
    scale=(c.c_uint32*2)()
    c.CDLL(None).mach_timebase_info(c.byref(scale))
    def usage(pid):
        info=(c.c_uint64*20)()  # rusage_info_v2
        if lib.proc_pid_rusage(pid,2,c.byref(info))!=0:
            return None
        return (info[2]+info[3])*scale[0]//scale[1],dict(rss=info[8],footprint=info[9])
else:
    def usage(pid):
        try:
            fields=Path(f'/proc/{pid}/stat').read_text().rsplit(')',1)[1].split()
            return ((int(fields[11])+int(fields[12]))*10**9//os.sysconf('SC_CLK_TCK'),
                    dict(rss=int(fields[21])*os.sysconf('SC_PAGE_SIZE')))
        except (OSError,IndexError,ValueError):
            return None


class Sampler:
    last=None
    def read(self,pid):
        result=usage(pid)
        if result is None:
            return None
        now=time.monotonic_ns()
        cpu,values=result
        if self.last and now>self.last[0]:
            values['cpu_cores']=max(0,cpu-self.last[1])/(now-self.last[0])
        self.last=now,cpu
        return time.time_ns(),values
