/* sample */
proc logistic data=work.train;
  model bad = age income;
run;
