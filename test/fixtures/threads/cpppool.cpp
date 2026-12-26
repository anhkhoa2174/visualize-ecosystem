#include <condition_variable>
#include <functional>
#include <future>
#include <iostream>
#include <mutex>
#include <queue>
#include <thread>
#include <vector>
class Pool {
  std::vector<std::thread> ws; std::queue<std::function<void()>> q; std::mutex m; std::condition_variable cv; bool stop=false;
public:
  Pool(int n){ for(int i=0;i<n;i++) ws.emplace_back([this]{
      for(;;){ std::function<void()> f;
        { std::unique_lock<std::mutex> l(m);
          cv.wait(l,[this]{return stop||!q.empty();});
          if(stop&&q.empty()) return;
          f=std::move(q.front()); q.pop(); }
        f(); } }); }
  template<class F> std::future<int> submit(F f){
    auto t=std::make_shared<std::packaged_task<int()>>(f); auto r=t->get_future();
    { std::lock_guard<std::mutex> l(m); q.emplace([t]{(*t)();}); }
    cv.notify_one(); return r; }
  ~Pool(){ { std::lock_guard<std::mutex> l(m); stop=true; } cv.notify_all(); for(auto&w:ws) w.join(); }
};
int main(){ Pool p(3); std::vector<std::future<int>> r;
  for(int i=0;i<4;i++) r.push_back(p.submit([i]{return i*i;}));
  for(auto&f:r) std::cout<<f.get()<<" ";
  std::cout<<"\n"; }
