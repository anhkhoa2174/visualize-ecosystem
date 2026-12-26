#include <iostream>
#include <thread>
#include <mutex>
#include <vector>
struct Log { std::mutex m; int n; Log(){ std::lock_guard<std::mutex> g(m); n=0; std::this_thread::sleep_for(std::chrono::milliseconds(1)); } static Log& get(){ static Log l; return l; } void add(){ std::lock_guard<std::mutex> g(m); n++; } };
int main(){ std::vector<std::thread> v; for(int i=0;i<3;i++) v.emplace_back([]{ Log::get().add(); }); for(auto&t:v) t.join(); std::cout<<Log::get().n<<"\n"; }
