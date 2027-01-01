if(new URLSearchParams(location.search).get('embedded')==='1')void import('./embedded-setup.tsx');
else void import('./main.tsx');
