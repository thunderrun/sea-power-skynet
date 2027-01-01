import {defineConfig} from 'vite';
export default defineConfig({root:'tools/shot-playground',envDir:false,worker:{format:'es'},build:{outDir:'../../dist/shot-playground',emptyOutDir:true}});
