#define _GNU_SOURCE
#include <dlfcn.h>
#include <stdlib.h>
#include <time.h>
#include <sys/time.h>

static long long offset(void) {
  const char *env = getenv("KEVLAR_CLOCK_OFFSET");
  if (!env || !*env) return 0;
  return atoll(env);
}

int clock_gettime(clockid_t clk, struct timespec *ts) {
  static int (*real_clock)(clockid_t, struct timespec *) = 0;
  if (!real_clock) real_clock = dlsym(RTLD_NEXT, "clock_gettime");
  int rc = real_clock(clk, ts);
  if (rc == 0 && clk == CLOCK_REALTIME) ts->tv_sec += (time_t)offset();
  return rc;
}

int gettimeofday(struct timeval *tv, void *tz) {
  static int (*real_gtod)(struct timeval *, void *) = 0;
  if (!real_gtod) real_gtod = dlsym(RTLD_NEXT, "gettimeofday");
  int rc = real_gtod(tv, tz);
  if (rc == 0 && tv) tv->tv_sec += (time_t)offset();
  return rc;
}

time_t time(time_t *tloc) {
  struct timespec ts;
  static int (*real_clock)(clockid_t, struct timespec *) = 0;
  if (!real_clock) real_clock = dlsym(RTLD_NEXT, "clock_gettime");
  if (real_clock(CLOCK_REALTIME, &ts) != 0) return (time_t)-1;
  ts.tv_sec += (time_t)offset();
  if (tloc) *tloc = ts.tv_sec;
  return ts.tv_sec;
}
