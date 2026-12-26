#include <future>
#include <iostream>
#include <thread>
int main(){ std::promise<int> p; auto f=p.get_future();
  std::thread t([&]{ p.set_value(7); });
  std::cout<<f.get()<<"\n";
  t.join(); }
